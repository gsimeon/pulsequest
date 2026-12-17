/**
 * Main-process SmartSpectra adapter verified against @smartspectra/node-sdk@3.6.0-rc.3.
 *
 * Security & privacy invariants:
 * - Reads PRESAGE_API_KEY only in the Electron main process; never sends it to the renderer.
 * - Opts out of aggregate SDK telemetry via `enableTelemetry: false`.
 * - Uses the documented breathing and cardio bundles so readiness can assess pulse.
 * - Does not start acquisition unless the RC3 device-readiness check passes.
 * - Discovers cameras via `SmartSpectraSDK.availableCameras()` and selects by discovered ID
 *   (`CameraSelection.byId`) because Windows cameras report `facing: 'unknown'`.
 * - Rejects low-confidence, missing/invalid stability metadata, or invalid payloads without inventing BPM.
 */
import {
  CameraSelection,
  breathingMetrics,
  cardioMetrics,
  MetricState,
  MetricType,
  ProcessingStatus,
  SmartSpectraErrorCode,
  SmartSpectraLogLevel,
  SmartSpectraSDK,
  ValidationCode,
  type CameraInfo,
  type DeviceReadinessResult,
  type MetricStatus,
  type ProcessingStatusValue,
  type SmartSpectraErrorCodeValue,
  type SmartSpectraOptions,
  type ValidationCodeValue
} from "@smartspectra/node-sdk";
import { decodeMetrics } from "@smartspectra/node-sdk/messages";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  INITIAL_SNAPSHOT,
  type CameraDiscoveryResult,
  type DiagnosticStage,
  type GameSignal,
  type PulseReading,
  type SensingDiagnostic,
  type SensingSnapshot,
  type StartResult
} from "../shared/contracts";
import { deriveGameSignal } from "./SignalProcessor";

/**
 * Per SDK model card docs on `Cardio.pulseRate`, `stable` corresponds to
 * confidence >= 40 (on the SDK's [0.0, 100.0] percentage scale).
 */
export const MINIMUM_PULSE_CONFIDENCE_PERCENT = 40;
/** Documented SmartSpectra pulse rate operating range (BPM). */
export const MIN_PULSE_BPM = 40;
export const MAX_PULSE_BPM = 110;
export const READINESS_TIMEOUT_MS = 15_000;
export const SDK_CLEANUP_TIMEOUT_MS = 3_000;
export const SHUTDOWN_CLEANUP_TIMEOUT_MS =
  READINESS_TIMEOUT_MS + SDK_CLEANUP_TIMEOUT_MS + SDK_CLEANUP_TIMEOUT_MS;

export type PulseExtractionResult =
  | { ok: true; reading: PulseReading }
  | {
      ok: false;
      reason: "empty" | "invalid" | "out-of-range" | "low-confidence";
      bpm?: number;
      confidencePercent?: number;
    };

export interface SmartSpectraSessionLike {
  on(event: "processingStatus", callback: (status: ProcessingStatusValue) => void): unknown;
  on(event: "validationStatus", callback: (code: ValidationCodeValue, timestampUs: number, hint: string) => void): unknown;
  on(event: "metricStatus", callback: (statuses: MetricStatus[], timestampUs: number) => void): unknown;
  on(event: "metrics", callback: (buf: Buffer, timestampUs: number) => void): unknown;
  on(event: "error", callback: (code: SmartSpectraErrorCodeValue, message: string, retryable: boolean) => void): unknown;
  useCamera(selection: ReturnType<typeof CameraSelection.byId>): unknown;
  checkDeviceReadiness(): Promise<DeviceReadinessResult>;
  start(): void;
  stopAsync(): Promise<void>;
  destroy(): Promise<void>;
}

export type DecodedMetrics = ReturnType<typeof decodeMetrics>;

export interface SmartSpectraAdapterDeps {
  availableCameras: () => CameraInfo[];
  createSdk: (options: SmartSpectraOptions) => SmartSpectraSessionLike;
  decodeMetrics: (buf: Buffer) => Partial<DecodedMetrics>;
  getApiKey: () => string;
  readinessMetrics: number[];
  readinessTimeoutMs: number;
  cleanupTimeoutMs: number;
}

const SMARTSPECTRA_SDK_VERSION = "3.6.0-rc.3";

function loadMainProcessApiKey(): string {
  const environmentKey = process.env.PRESAGE_API_KEY?.trim();
  if (environmentKey) return environmentKey;

  try {
    const contents = readFileSync(join(process.cwd(), ".env"), "utf8");
    const match = contents.match(/^\s*PRESAGE_API_KEY\s*=\s*["']?([^"' \r\n]+)["']?\s*$/m);
    return match?.[1]?.trim() ?? "";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

const DEFAULT_DEPS: SmartSpectraAdapterDeps = {
  availableCameras: () => SmartSpectraSDK.availableCameras(),
  createSdk: (options) => new SmartSpectraSDK(options),
  decodeMetrics: (buf) => decodeMetrics(buf),
  getApiKey: loadMainProcessApiKey,
  readinessMetrics: [...breathingMetrics, ...cardioMetrics],
  readinessTimeoutMs: READINESS_TIMEOUT_MS,
  cleanupTimeoutMs: SDK_CLEANUP_TIMEOUT_MS
};

function redactDiagnosticMessage(message: string, apiKey: string): string {
  const withKeyRedacted = apiKey ? message.split(apiKey).join("[REDACTED]") : message;
  return withKeyRedacted
    .replace(/(PRESAGE_API_KEY\s*[=:]\s*)[^\s,;]+/gi, "$1[REDACTED]")
    .replace(/(authorization\s*[:=]\s*bearer\s+)[^\s,;]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:api[_-]?key|access[_-]?token|token)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/\s+/g, " ")
    .slice(0, 500);
}

function logDiagnostic(
  stage: DiagnosticStage,
  code: unknown,
  retryable: boolean,
  cameraInitialized: boolean,
  message: string,
  apiKey: string
): void {
  console.error(JSON.stringify({
    scope: "pulsequest.smartspectra",
    timestamp: new Date().toISOString(),
    stage,
    code: String(code ?? "UNKNOWN"),
    retryable,
    sdkVersion: SMARTSPECTRA_SDK_VERSION,
    cameraInitialized,
    detail: redactDiagnosticMessage(message, apiKey)
  }));
}

function getErrorCode(error: unknown): unknown {
  return error && typeof error === "object" && "code" in error
    ? (error as { code: unknown }).code
    : "UNKNOWN";
}

function isRetryableError(error: unknown, fallback: boolean): boolean {
  return error && typeof error === "object" && "retryable" in error &&
    typeof (error as { retryable: unknown }).retryable === "boolean"
    ? (error as { retryable: boolean }).retryable
    : fallback;
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (value && typeof value === "object" && "toNumber" in value && typeof (value as { toNumber: () => number }).toNumber === "function") {
    const converted = (value as { toNumber: () => number }).toNumber();
    return Number.isFinite(converted) ? converted : null;
  }
  return null;
}

/**
 * Extracts and validates the latest pulse reading from a decoded SmartSpectra `Metrics` message.
 * Normalizes SDK confidence from [0, 100] to [0, 1] for `PulseReading.confidence`.
 */
export function extractPulseReading(
  decoded: Partial<DecodedMetrics>,
  fallbackTimestampUs?: number
): PulseExtractionResult {
  const entries = decoded.cardio?.pulseRate;
  if (!Array.isArray(entries) || entries.length === 0) {
    return { ok: false, reason: "empty" };
  }

  const latest = entries[entries.length - 1];
  const bpm = latest?.value;
  const confidence = latest?.confidence;

  if (
    typeof bpm !== "number" ||
    !Number.isFinite(bpm) ||
    bpm <= 0 ||
    typeof confidence !== "number" ||
    !Number.isFinite(confidence) ||
    confidence < 0 ||
    confidence > 100 ||
    typeof latest.stable !== "boolean"
  ) {
    return { ok: false, reason: "invalid" };
  }

  if (bpm < MIN_PULSE_BPM || bpm > MAX_PULSE_BPM) {
    return { ok: false, reason: "out-of-range", bpm };
  }

  if (!latest.stable || confidence < MINIMUM_PULSE_CONFIDENCE_PERCENT) {
    return { ok: false, reason: "low-confidence", confidencePercent: confidence };
  }

  const tsUs =
    toFiniteNumber(latest.timestamp) ??
    (typeof fallbackTimestampUs === "number" && Number.isFinite(fallbackTimestampUs) && fallbackTimestampUs > 0
      ? fallbackTimestampUs
      : null);

  const capturedAt = tsUs && tsUs > 0 ? new Date(Math.round(tsUs / 1000)).toISOString() : new Date().toISOString();

  return {
    ok: true,
    reading: {
      bpm: Math.round(bpm),
      confidence: confidence / 100,
      capturedAt
    }
  };
}

function formatSdkError(code: unknown): string {
  switch (code) {
    case "PREFLIGHT_TIMEOUT":
      return "SmartSpectra readiness timed out. Restore network access and try again.";
    case SmartSpectraErrorCode.kAuthenticationFailed:
      return "Presage authentication failed. Verify the configured API key and network access.";
    case SmartSpectraErrorCode.kCreditExhausted:
      return "Presage API credits are exhausted for this key. Check the account plan.";
    case SmartSpectraErrorCode.kMetricNotAuthorized:
      return "Pulse-rate measurement is not authorized for this key. Check the account plan.";
    case SmartSpectraErrorCode.kInputUnavailable:
      return "The selected camera is unavailable or already in use by another app.";
    case SmartSpectraErrorCode.kNetworkError:
    case SmartSpectraErrorCode.kServerError:
      return "Could not reach the SmartSpectra service. Restore network access and try again.";
    case SmartSpectraErrorCode.kSustainedLowFrameRate:
      return "Camera frame rate stayed too low for reliable sensing. Close other camera-heavy apps.";
    case SmartSpectraErrorCode.kConfigurationFailed:
      return "SmartSpectra setup failed. Check SDK model prerequisites and try again.";
    default:
      return "SmartSpectra encountered an unexpected error. Check the desktop diagnostics before retrying.";
  }
}

function formatValidationHint(code: ValidationCodeValue, hint: string, apiKey: string): string {
  const trimmed = redactDiagnosticMessage(hint, apiKey).trim();
  if (trimmed) return trimmed;

  switch (code) {
    case ValidationCode.kNoFaceFound:
      return "No face detected. Position your face in front of the camera.";
    case ValidationCode.kMultipleFacesFound:
      return "Multiple faces detected. Keep only one person in frame.";
    case ValidationCode.kFaceNotCentered:
      return "Center your face in the camera frame.";
    case ValidationCode.kTooDark:
      return "Scene is too dark. Add even front lighting.";
    case ValidationCode.kTooBright:
      return "Scene is too bright. Reduce direct glare.";
    case ValidationCode.kExcessiveMotion:
      return "Too much movement. Hold still for a steady reading.";
    case ValidationCode.kFrameRateTooLow:
      return "Camera frame rate is low. Close other camera/heavy apps.";
    case ValidationCode.kCameraTuning:
      return "Camera exposure is adjusting. Hold still for a moment.";
    case ValidationCode.kFaceTooClose:
      return "Move slightly farther from the camera.";
    case ValidationCode.kFaceTooFar:
      return "Move slightly closer to the camera.";
    case ValidationCode.kFaceTooHigh:
    case ValidationCode.kFaceTooLow:
    case ValidationCode.kFaceNotForward:
      return "Look toward the camera with your face centered.";
    default:
      return "Adjust framing and lighting for a clearer signal.";
  }
}

function formatPulseMetricStatus(statuses: MetricStatus[], apiKey: string): string | null {
  const pulseStatus = statuses.find((status) => status.metric === MetricType.PULSE_RATE);
  if (!pulseStatus) return null;

  const hint = redactDiagnosticMessage(pulseStatus.validation.hint, apiKey);
  switch (pulseStatus.state) {
    case MetricState.kPreparing:
      return "Preparing the pulse measurement...";
    case MetricState.kMeasuring:
      return "Hold still, face the camera, and keep your face centered in good lighting.";
    case MetricState.kNeedsAction:
      if (pulseStatus.validation.code === ValidationCode.kNoFaceFound) {
        return "No face found. Move into the camera frame, face the camera, and improve the lighting.";
      }
      if (pulseStatus.validation.code === ValidationCode.kMultipleFacesFound) {
        return "More than one face found. Make sure only one person is in the camera frame.";
      }
      return hint || "Adjust your position so the camera can detect your face.";
    case MetricState.kProcessing:
      return "Signal captured. Processing the pulse measurement...";
    case MetricState.kDone:
      return "Pulse measurement received.";
    case MetricState.kNotAuthorized:
      return "The current SmartSpectra key or plan does not authorize pulse-rate measurements.";
    case MetricState.kUnsupported:
      return "Pulse-rate measurement is not supported on this device.";
    case MetricState.kFailed:
      return hint ? `Pulse measurement failed: ${hint}` : "Pulse measurement failed. Try again.";
    default:
      return "Pulse measurement status changed.";
  }
}

export class SmartSpectraAdapter {
  private readonly deps: SmartSpectraAdapterDeps;
  private readonly listeners = new Set<(snapshot: SensingSnapshot) => void>();
  private sdk: SmartSpectraSessionLike | null = null;
  private activeApiKey = "";
  private cameraInitialized = false;
  private sessionGeneration = 0;
  private startRequestGeneration = 0;
  private transitionChain: Promise<void> = Promise.resolve();
  private snapshot: SensingSnapshot;

  constructor(deps: Partial<SmartSpectraAdapterDeps> = {}) {
    this.deps = { ...DEFAULT_DEPS, ...deps };
    let hasKey = false;
    let configurationError: unknown = null;
    try {
      hasKey = Boolean(this.deps.getApiKey());
    } catch (error) {
      configurationError = error;
      logDiagnostic(
        "configuration",
        "API_KEY_READ_FAILED",
        true,
        false,
        error instanceof Error ? error.message : String(error),
        ""
      );
    }

    this.snapshot = hasKey
      ? {
          ...INITIAL_SNAPSHOT,
          status: "idle",
          message: "Ready. Confirm camera consent and click Start sensing.",
          diagnostic: null
        }
      : configurationError
        ? {
            ...INITIAL_SNAPSHOT,
            status: "error",
            message: "Could not read the local SmartSpectra API-key configuration.",
            diagnostic: {
              stage: "configuration",
              code: "API_KEY_READ_FAILED",
              retryable: true
            }
          }
      : {
          ...INITIAL_SNAPSHOT,
          status: "not-configured",
          message: "PRESAGE_API_KEY is not configured. Follow the local setup instructions.",
          diagnostic: {
            stage: "configuration",
            code: "API_KEY_MISSING",
            retryable: true
          }
        };
  }

  getSnapshot(): SensingSnapshot {
    return this.snapshot;
  }

  getGameSignal(nowMs = Date.now()): GameSignal {
    return deriveGameSignal(this.snapshot.reading, nowMs);
  }

  private reportFailure(
    stage: DiagnosticStage,
    code: unknown,
    retryable: boolean,
    safeMessage: string,
    rawMessage: string,
    cameraLabel: string | null,
    apiKey: string,
    cameraInitialized = this.cameraInitialized
  ): StartResult {
    const codeString = String(code ?? "UNKNOWN");
    logDiagnostic(stage, codeString, retryable, cameraInitialized, rawMessage, apiKey);
    const diagnostic: SensingDiagnostic = {
      stage,
      code: codeString,
      retryable
    };
    this.updateSnapshot({
      status: "error",
      cameraLabel,
      reading: null,
      message: safeMessage,
      diagnostic
    });
    return { ok: false, message: safeMessage };
  }

  listCameras(): CameraDiscoveryResult {
    try {
      const cameras = this.deps.availableCameras();
      if (!Array.isArray(cameras) || cameras.length === 0) {
        const message = "Connect or enable a webcam, then retry camera discovery.";
        const diagnostic: SensingDiagnostic = {
          stage: "camera",
          code: "CAMERA_NOT_FOUND",
          retryable: true
        };
        logDiagnostic(
          diagnostic.stage,
          diagnostic.code,
          diagnostic.retryable,
          false,
          "SmartSpectra returned no available cameras.",
          ""
        );
        return { ok: false, reason: "no-cameras", message, diagnostic };
      }

      return {
        ok: true,
        cameras: cameras.map((camera) => ({
          id: camera.id,
          label: camera.name?.trim() || camera.id
        }))
      };
    } catch {
      const message =
        "Check Windows camera privacy permissions, close other camera apps, and retry.";
      const diagnostic: SensingDiagnostic = {
        stage: "camera",
        code: "CAMERA_DISCOVERY_FAILED",
        retryable: true
      };
      logDiagnostic(
        diagnostic.stage,
        diagnostic.code,
        diagnostic.retryable,
        false,
        "SmartSpectra camera discovery raised an error.",
        ""
      );
      return { ok: false, reason: "discovery-failed", message, diagnostic };
    }
  }

  subscribe(listener: (snapshot: SensingSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async start(preferredCameraId?: string): Promise<StartResult> {
    const requestGeneration = ++this.startRequestGeneration;
    const interruptedStartResult = (): StartResult => ({
      ok: false,
      message: requestGeneration !== this.startRequestGeneration
        ? "Sensing start was cancelled."
        : this.snapshot.message
    });
    return this.enqueue(async () => {
      let apiKey: string;
      try {
        apiKey = this.deps.getApiKey();
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        return this.reportFailure(
          "configuration",
          "API_KEY_READ_FAILED",
          true,
          "Could not read the local SmartSpectra API-key configuration.",
          detail,
          null,
          ""
        );
      }

      if (!apiKey) {
        this.updateSnapshot({
          status: "not-configured",
          reading: null,
          diagnostic: {
            stage: "configuration",
            code: "API_KEY_MISSING",
            retryable: true
          },
          message: "PRESAGE_API_KEY is not configured. Follow the local setup instructions."
        });
        return { ok: false, message: this.snapshot.message };
      }

      if (this.sdk && this.snapshot.status === "measuring") {
        return { ok: true, message: this.snapshot.message };
      }

      this.sessionGeneration += 1;
      const previousSessionReleased = await this.teardownSdk();
      if (requestGeneration !== this.startRequestGeneration) {
        return interruptedStartResult();
      }
      if (!previousSessionReleased) {
        return this.reportFailure(
          "shutdown",
          "PREVIOUS_SESSION_RELEASE_FAILED",
          true,
          "The previous sensing session did not shut down cleanly. Restart PulseQuest before retrying.",
          "The previous SDK session could not be fully released.",
          this.snapshot.cameraLabel,
          apiKey,
          false
        );
      }

      this.updateSnapshot({
        status: "discovering-camera",
        reading: null,
        diagnostic: null,
        message: "Discovering available cameras..."
      });

      let cameras: CameraInfo[];
      try {
        cameras = this.deps.availableCameras();
      } catch (err) {
        return this.reportFailure(
          "camera",
          "CAMERA_DISCOVERY_FAILED",
          true,
          "Camera discovery failed. Check camera permissions and try again.",
          err instanceof Error ? err.message : String(err),
          null,
          apiKey,
          false
        );
      }

      if (!Array.isArray(cameras) || cameras.length === 0) {
        return this.reportFailure(
          "camera",
          "CAMERA_NOT_FOUND",
          true,
          "No camera detected. Connect a webcam and try again.",
          "SmartSpectra returned no available cameras.",
          null,
          apiKey,
          false
        );
      }

      const selectedCamera = preferredCameraId
        ? cameras.find((camera) => camera.id === preferredCameraId)
        : cameras[0];
      if (!selectedCamera) {
        return this.reportFailure(
          "camera",
          "SELECTED_CAMERA_UNAVAILABLE",
          true,
          "Selected camera is no longer available. Refresh cameras and try again.",
          "The selected camera ID was not present in the discovered camera list.",
          null,
          apiKey,
          false
        );
      }

      const cameraLabel = selectedCamera.name?.trim() || selectedCamera.id;
      const generation = (this.sessionGeneration += 1);
      this.updateSnapshot({
        status: "discovering-camera",
        cameraLabel,
        reading: null,
        message: "Camera found. Connecting to the selected camera..."
      });

      let sdk: SmartSpectraSessionLike;
      try {
        sdk = this.deps.createSdk({
          apiKey,
          requestedMetrics: [...this.deps.readinessMetrics],
          enableTelemetry: false,
          logLevel: SmartSpectraLogLevel.kWarning
        });
      } catch (err) {
        const code = getErrorCode(err);
        return this.reportFailure(
          "configuration",
          code,
          isRetryableError(err, false),
          formatSdkError(code),
          err instanceof Error ? err.message : String(err),
          cameraLabel,
          apiKey,
          false
        );
      }

      let stage: DiagnosticStage = "camera";
      let cameraInitialized = false;
      this.sdk = sdk;
      this.activeApiKey = apiKey;
      this.attachSdkListeners(sdk, generation, apiKey, () => stage);

      try {
        sdk.useCamera(CameraSelection.byId(selectedCamera.id));
        cameraInitialized = true;
        this.cameraInitialized = true;
        stage = "readiness";
        this.updateSnapshot({
          status: "checking-readiness",
          cameraLabel,
          reading: null,
          message: "Camera connected. Checking device readiness..."
        });
        const readiness = await this.withTimeout(
          sdk.checkDeviceReadiness(),
          this.deps.readinessTimeoutMs,
          "PREFLIGHT_TIMEOUT"
        );
        if (generation !== this.sessionGeneration) {
          return requestGeneration !== this.startRequestGeneration
            ? interruptedStartResult()
            : { ok: false, message: this.snapshot.message };
        }

        if (readiness.verdict !== "ready") {
          this.sessionGeneration += 1;
          const released = await this.teardownSdk();
          const readinessMessage = readiness.verdict === "blocked"
            ? "SmartSpectra preflight did not pass (blocked). Check SDK model prerequisites, then try again."
            : "SmartSpectra preflight did not pass (inconclusive). Restore network access and try again.";
          const message = released
            ? `${readinessMessage} Measurement was not started.`
            : `${readinessMessage} Camera cleanup could not be verified; restart PulseQuest.`;
          return this.reportFailure(
            "readiness",
            `PREFLIGHT_${readiness.verdict.toUpperCase()}`,
            readiness.verdict === "inconclusive",
            message,
            readiness.reason,
            cameraLabel,
            apiKey,
            cameraInitialized
          );
        }

        if (generation !== this.sessionGeneration) {
          return requestGeneration !== this.startRequestGeneration
            ? interruptedStartResult()
            : { ok: false, message: this.snapshot.message };
        }

        stage = "acquisition";
        sdk.start();
      } catch (err) {
        if (generation !== this.sessionGeneration ||
          requestGeneration !== this.startRequestGeneration) {
          return interruptedStartResult();
        }
        const code = getErrorCode(err);
        this.sessionGeneration += 1;
        const released = await this.teardownSdk();
        const baseMessage = formatSdkError(code);
        const safeMessage = released
          ? baseMessage
          : `${baseMessage} Camera cleanup could not be verified; restart PulseQuest.`;
        const rawMessage = err instanceof Error ? err.message : String(err);
        return this.reportFailure(
          stage,
          code,
          isRetryableError(err, stage !== "camera"),
          safeMessage,
          rawMessage,
          cameraLabel,
          apiKey,
          cameraInitialized
        );
      }

      if (generation !== this.sessionGeneration) {
        return requestGeneration !== this.startRequestGeneration
          ? interruptedStartResult()
          : { ok: false, message: this.snapshot.message };
      }

      const message = "Camera active. Hold still in even lighting while pulse signal stabilizes...";
      this.updateSnapshot({
        status: "measuring",
        cameraLabel,
        reading: null,
        diagnostic: null,
        message
      });
      return { ok: true, message };
    });
  }

  async stop(): Promise<StartResult> {
    // Cancel a queued or pending start immediately, even if it is still waiting
    // inside an SDK readiness call. The serialized operation will clean up.
    this.startRequestGeneration += 1;
    this.sessionGeneration += 1;
    return this.enqueue(async () => {
      if (!this.sdk) {
        let hasKey: boolean;
        try {
          hasKey = Boolean(this.deps.getApiKey());
        } catch (error) {
          return this.reportFailure(
            "configuration",
            "API_KEY_READ_FAILED",
            true,
            "Could not read the local SmartSpectra API-key configuration.",
            error instanceof Error ? error.message : String(error),
            null,
            ""
          );
        }
        const message = hasKey ? "Measurement stopped." : "PRESAGE_API_KEY is not set in this terminal session.";
        this.updateSnapshot({
          status: hasKey ? "idle" : "not-configured",
          reading: null,
          diagnostic: null,
          message
        });
        return { ok: true, message };
      }

      this.updateSnapshot({
        status: "stopping",
        reading: null,
        message: "Stopping camera acquisition..."
      });

      const released = await this.teardownSdk();
      if (!released) {
        return this.reportFailure(
          "shutdown",
          "SDK_RELEASE_FAILED",
          true,
          "The camera could not be fully released. Restart PulseQuest before trying again.",
          "One or more SDK cleanup operations failed.",
          this.snapshot.cameraLabel,
          ""
        );
      }

      const message = "Measurement stopped. Camera released.";
      this.updateSnapshot({
        status: "idle",
        reading: null,
        diagnostic: null,
        message
      });
      return { ok: true, message };
    });
  }

  async destroy(): Promise<void> {
    this.startRequestGeneration += 1;
    this.sessionGeneration += 1;
    await this.enqueue(async () => {
      await this.teardownSdk();
    });
  }

  private attachSdkListeners(
    sdk: SmartSpectraSessionLike,
    generation: number,
    apiKey: string,
    getCurrentStage: () => DiagnosticStage
  ): void {
    sdk.on("processingStatus", (status) => {
      if (generation !== this.sessionGeneration) return;

      switch (status) {
        case ProcessingStatus.kRunning:
          if (this.snapshot.status !== "measuring") {
            this.updateSnapshot({
              status: "measuring",
              message: "Camera active. Hold still in even lighting while pulse signal stabilizes..."
            });
          }
          break;
        case ProcessingStatus.kStopping:
          if (this.snapshot.status !== "error") {
            this.updateSnapshot({ status: "stopping", reading: null });
          }
          break;
        case ProcessingStatus.kIdle:
          if (this.snapshot.status === "stopping") {
            this.updateSnapshot({
              status: "idle",
              reading: null,
              message: "Measurement stopped. Camera released."
            });
          }
          break;
        case ProcessingStatus.kError:
          this.handleAsyncSdkFailure(
            generation,
            getCurrentStage(),
            "SDK_PROCESSING_FAILED",
            true,
            "SmartSpectra processing entered an error state.",
            apiKey
          );
          break;
      }
    });

    sdk.on("validationStatus", (code, _timestampUs, hint) => {
      if (generation !== this.sessionGeneration) return;
      if (this.snapshot.status !== "measuring") return;

      if (code === ValidationCode.kOk) {
        if (!this.snapshot.reading) {
          this.updateSnapshot({
            message: "Signal locked. Waiting for pulse window to stabilize..."
          });
        }
        return;
      }

      this.updateSnapshot({
        reading: null,
        message: formatValidationHint(code, hint, apiKey)
      });
    });

    sdk.on("metricStatus", (statuses) => {
      if (generation !== this.sessionGeneration) return;
      if (this.snapshot.status !== "measuring") return;

      const message = formatPulseMetricStatus(statuses, apiKey);
      if (message) {
        this.updateSnapshot({
          reading: null,
          message
        });
      }
    });

    sdk.on("metrics", (buf, timestampUs) => {
      if (generation !== this.sessionGeneration) return;
      if (this.snapshot.status !== "measuring") return;

      let decoded: Partial<DecodedMetrics>;
      try {
        decoded = this.deps.decodeMetrics(buf);
      } catch (error) {
        logDiagnostic(
          "acquisition",
          "METRICS_DECODE_FAILED",
          true,
          this.cameraInitialized,
          error instanceof Error ? error.message : String(error),
          apiKey
        );
        this.updateSnapshot({
          reading: null,
          message: "Received malformed metrics payload from SmartSpectra."
        });
        return;
      }

      const result = extractPulseReading(decoded, timestampUs);
      if (result.ok) {
        this.updateSnapshot({
          status: "measuring",
          reading: result.reading,
          message: "Receiving validated pulse rate from SmartSpectra."
        });
      } else if (result.reason === "out-of-range") {
        const bpmRounded = Math.round(result.bpm ?? 0);
        this.updateSnapshot({
          reading: null,
          message: `Pulse reading (${bpmRounded} BPM) is outside the documented ${MIN_PULSE_BPM}-${MAX_PULSE_BPM} BPM operating range and was ignored.`
        });
      } else if (result.reason === "low-confidence") {
        const pct = Math.round(result.confidencePercent ?? 0);
        this.updateSnapshot({
          reading: null,
          message: `Signal confidence too low (${pct}%). Hold still in even lighting.`
        });
      } else if (result.reason === "empty") {
        this.updateSnapshot({
          reading: null,
          message: "Waiting for a valid pulse measurement..."
        });
      } else if (result.reason === "invalid") {
        this.updateSnapshot({
          reading: null,
          message: "Rejected invalid pulse reading from SDK payload."
        });
      }
    });

    sdk.on("error", (code, message, retryable) => {
      if (
        generation !== this.sessionGeneration &&
        generation + 1 === this.sessionGeneration &&
        this.snapshot.status === "error" &&
        this.snapshot.diagnostic?.code === "SDK_PROCESSING_FAILED"
      ) {
        const stage = getCurrentStage();
        logDiagnostic(stage, code, retryable, this.cameraInitialized, message, apiKey);
        this.updateSnapshot({
          message: formatSdkError(code),
          diagnostic: {
            stage,
            code: String(code ?? "UNKNOWN"),
            retryable
          }
        });
        return;
      }
      this.handleAsyncSdkFailure(generation, getCurrentStage(), code, retryable, message, apiKey);
    });
  }

  private handleAsyncSdkFailure(
    generation: number,
    stage: DiagnosticStage,
    code: unknown,
    retryable: boolean,
    rawMessage: string,
    apiKey: string
  ): void {
    if (generation !== this.sessionGeneration) return;

    const safeMessage = formatSdkError(code);
    const diagnostic: SensingDiagnostic = {
      stage,
      code: String(code ?? "UNKNOWN"),
      retryable
    };
    logDiagnostic(stage, code, retryable, this.cameraInitialized, rawMessage, apiKey);
    const errorGeneration = ++this.sessionGeneration;
    this.updateSnapshot({
      status: "error",
      reading: null,
      message: safeMessage,
      diagnostic
    });
    void this.enqueue(async () => {
      if (errorGeneration !== this.sessionGeneration) return;
      const released = await this.teardownSdk();
      if (!released) {
        this.updateSnapshot({
          message: `${safeMessage} Camera cleanup could not be verified; restart PulseQuest.`,
          diagnostic: {
            stage: "shutdown",
            code: "SDK_RELEASE_FAILED",
            retryable: true
          }
        });
      }
    });
  }

  private async teardownSdk(): Promise<boolean> {
    const activeSdk = this.sdk;
    const apiKey = this.activeApiKey;
    const cameraInitialized = this.cameraInitialized;
    this.sdk = null;
    this.activeApiKey = "";
    this.cameraInitialized = false;
    if (!activeSdk) return true;

    let released = true;
    try {
      await this.withTimeout(
        activeSdk.stopAsync(),
        this.deps.cleanupTimeoutMs,
        "SDK_STOP_TIMEOUT"
      );
    } catch (error) {
      released = false;
      const code = getErrorCode(error);
      logDiagnostic(
        "shutdown",
        code === "SDK_STOP_TIMEOUT" ? "SDK_STOP_TIMEOUT" : "SDK_STOP_FAILED",
        true,
        cameraInitialized,
        error instanceof Error ? error.message : String(error),
        apiKey
      );
    }
    try {
      await this.withTimeout(
        activeSdk.destroy(),
        this.deps.cleanupTimeoutMs,
        "SDK_DESTROY_TIMEOUT"
      );
    } catch (error) {
      released = false;
      const code = getErrorCode(error);
      logDiagnostic(
        "shutdown",
        code === "SDK_DESTROY_TIMEOUT" ? "SDK_DESTROY_TIMEOUT" : "SDK_DESTROY_FAILED",
        true,
        cameraInitialized,
        error instanceof Error ? error.message : String(error),
        apiKey
      );
    }
    return released;
  }

  private async withTimeout<T>(
    operation: Promise<T>,
    timeoutMs: number,
    timeoutCode: string
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(Object.assign(new Error(`Operation timed out after ${timeoutMs} ms.`), {
          code: timeoutCode
        }));
      }, timeoutMs);
      timer.unref?.();
    });

    try {
      return await Promise.race([operation, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private updateSnapshot(patch: Partial<SensingSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) {
      try {
        listener(this.snapshot);
      } catch {
        // Isolate subscriber exceptions from SDK callbacks.
      }
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.transitionChain.then(operation, operation);
    this.transitionChain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }
}
