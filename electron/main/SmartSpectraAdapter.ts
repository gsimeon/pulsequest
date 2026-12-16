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
  type CameraOption,
  type PulseReading,
  type SensingSnapshot,
  type StartResult
} from "../shared/contracts";

/**
 * Per SDK model card docs on `Cardio.pulseRate`, `stable` corresponds to
 * confidence >= 40 (on the SDK's [0.0, 100.0] percentage scale).
 */
export const MINIMUM_PULSE_CONFIDENCE_PERCENT = 40;
/** Documented SmartSpectra pulse rate operating range (BPM). */
export const MIN_PULSE_BPM = 40;
export const MAX_PULSE_BPM = 110;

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
}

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
  readinessMetrics: [...breathingMetrics, ...cardioMetrics]
};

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

function formatSdkError(code: unknown, rawMessage?: string): string {
  const detail = rawMessage?.trim();
  const suffix = detail ? ` (${detail})` : "";

  switch (code) {
    case SmartSpectraErrorCode.kAuthenticationFailed:
      return `Presage authentication failed. Verify PRESAGE_API_KEY is valid${suffix}.`;
    case SmartSpectraErrorCode.kCreditExhausted:
      return `Presage API credits exhausted for this key${suffix}.`;
    case SmartSpectraErrorCode.kMetricNotAuthorized:
      return `Pulse rate metric is not authorized for this PRESAGE_API_KEY${suffix}.`;
    case SmartSpectraErrorCode.kInputUnavailable:
      return `Selected camera is unavailable or already in use by another app${suffix}.`;
    case SmartSpectraErrorCode.kNetworkError:
    case SmartSpectraErrorCode.kServerError:
      return `Network or server error communicating with Presage authentication/processing${suffix}.`;
    case SmartSpectraErrorCode.kSustainedLowFrameRate:
      return `Camera frame rate stayed too low for reliable sensing${suffix}.`;
    case SmartSpectraErrorCode.kConfigurationFailed:
      return `SmartSpectra configuration failed${suffix}.`;
    default:
      return detail || "SmartSpectra encountered an unexpected sensing error.";
  }
}

function formatValidationHint(code: ValidationCodeValue, hint: string): string {
  const trimmed = hint.trim();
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

function formatPulseMetricStatus(statuses: MetricStatus[]): string | null {
  const pulseStatus = statuses.find((status) => status.metric === MetricType.PULSE_RATE);
  if (!pulseStatus) return null;

  const hint = pulseStatus.validation.hint;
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
  private sessionGeneration = 0;
  private transitionChain: Promise<void> = Promise.resolve();
  private snapshot: SensingSnapshot;

  constructor(deps: Partial<SmartSpectraAdapterDeps> = {}) {
    this.deps = { ...DEFAULT_DEPS, ...deps };
    const hasKey = Boolean(this.deps.getApiKey());
    this.snapshot = hasKey
      ? {
          ...INITIAL_SNAPSHOT,
          status: "idle",
          message: "Ready. Confirm camera consent and click Start sensing."
        }
      : {
          ...INITIAL_SNAPSHOT,
          status: "not-configured",
          message: "PRESAGE_API_KEY is not set in this terminal session."
        };
  }

  getSnapshot(): SensingSnapshot {
    return this.snapshot;
  }

  listCameras(): CameraOption[] {
    try {
      return this.deps.availableCameras().map((camera) => ({
        id: camera.id,
        label: camera.name?.trim() || camera.id
      }));
    } catch {
      return [];
    }
  }

  subscribe(listener: (snapshot: SensingSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async start(preferredCameraId?: string): Promise<StartResult> {
    return this.enqueue(async () => {
      const apiKey = this.deps.getApiKey();
      if (!apiKey) {
        this.updateSnapshot({
          status: "error",
          reading: null,
          message: "PRESAGE_API_KEY is not set in this terminal session."
        });
        return { ok: false, message: this.snapshot.message };
      }

      if (this.sdk && this.snapshot.status === "measuring") {
        return { ok: true, message: this.snapshot.message };
      }

      this.sessionGeneration += 1;
      await this.teardownSdk();

      this.updateSnapshot({
        status: "discovering-camera",
        reading: null,
        message: "Discovering available cameras..."
      });

      let cameras: CameraInfo[];
      try {
        cameras = this.deps.availableCameras();
      } catch (err) {
        const message = `Camera discovery failed: ${err instanceof Error ? err.message : String(err)}`;
        this.updateSnapshot({
          status: "error",
          cameraLabel: null,
          reading: null,
          message
        });
        return { ok: false, message };
      }

      if (!Array.isArray(cameras) || cameras.length === 0) {
        const message = "No camera detected. Connect a webcam and try again.";
        this.updateSnapshot({
          status: "error",
          cameraLabel: null,
          reading: null,
          message
        });
        return { ok: false, message };
      }

      const selectedCamera = preferredCameraId
        ? cameras.find((camera) => camera.id === preferredCameraId)
        : cameras[0];
      if (!selectedCamera) {
        const message = "Selected camera is no longer available. Refresh cameras and try again.";
        this.updateSnapshot({
          status: "error",
          cameraLabel: null,
          reading: null,
          message
        });
        return { ok: false, message };
      }

      const cameraLabel = selectedCamera.name?.trim() || selectedCamera.id;
      const generation = (this.sessionGeneration += 1);

      let sdk: SmartSpectraSessionLike;
      try {
        sdk = this.deps.createSdk({
          apiKey,
          requestedMetrics: [...this.deps.readinessMetrics],
          enableTelemetry: false,
          logLevel: SmartSpectraLogLevel.kWarning
        });
      } catch (err) {
        const message = `Failed to initialize SmartSpectra SDK: ${err instanceof Error ? err.message : String(err)}`;
        this.updateSnapshot({
          status: "error",
          cameraLabel,
          reading: null,
          message
        });
        return { ok: false, message };
      }

      this.sdk = sdk;
      this.attachSdkListeners(sdk, generation);

      try {
        sdk.useCamera(CameraSelection.byId(selectedCamera.id));
        const readiness = await sdk.checkDeviceReadiness();
        if (readiness.verdict !== "ready") {
          this.sessionGeneration += 1;
          await this.teardownSdk();
          const message =
            `SmartSpectra preflight did not pass (${readiness.verdict}). ` +
            `${readiness.reason} Measurement was not started to avoid an SDK crash.`;
          this.updateSnapshot({
            status: "error",
            cameraLabel,
            reading: null,
            message
          });
          return { ok: false, message };
        }

        sdk.start();
      } catch (err) {
        const code = err && typeof err === "object" && "code" in err ? (err as { code: unknown }).code : undefined;
        const rawMsg = err instanceof Error ? err.message : String(err);
        const message = formatSdkError(code, rawMsg);
        this.sessionGeneration += 1;
        await this.teardownSdk();
        this.updateSnapshot({
          status: "error",
          cameraLabel,
          reading: null,
          message
        });
        return { ok: false, message };
      }

      const message = "Camera active. Hold still in even lighting while pulse signal stabilizes...";
      this.updateSnapshot({
        status: "measuring",
        cameraLabel,
        reading: null,
        message
      });
      return { ok: true, message };
    });
  }

  async stop(): Promise<StartResult> {
    return this.enqueue(async () => {
      this.sessionGeneration += 1;

      if (!this.sdk) {
        const hasKey = Boolean(this.deps.getApiKey());
        const message = hasKey ? "Measurement stopped." : "PRESAGE_API_KEY is not set in this terminal session.";
        this.updateSnapshot({
          status: hasKey ? "idle" : "not-configured",
          reading: null,
          message
        });
        return { ok: true, message };
      }

      this.updateSnapshot({
        status: "stopping",
        message: "Stopping camera acquisition..."
      });

      await this.teardownSdk();

      const message = "Measurement stopped. Camera released.";
      this.updateSnapshot({
        status: "idle",
        reading: null,
        message
      });
      return { ok: true, message };
    });
  }

  async destroy(): Promise<void> {
    await this.enqueue(async () => {
      this.sessionGeneration += 1;
      await this.teardownSdk();
    });
  }

  private attachSdkListeners(sdk: SmartSpectraSessionLike, generation: number): void {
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
            this.updateSnapshot({ status: "stopping" });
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
          this.updateSnapshot({
            status: "error",
            reading: null
          });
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
        message: formatValidationHint(code, hint)
      });
    });

    sdk.on("metricStatus", (statuses) => {
      if (generation !== this.sessionGeneration) return;
      if (this.snapshot.status !== "measuring") return;

      const message = formatPulseMetricStatus(statuses);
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
      } catch {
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

    sdk.on("error", (code, message) => {
      if (generation !== this.sessionGeneration) return;
      this.updateSnapshot({
        status: "error",
        reading: null,
        message: formatSdkError(code, message)
      });
    });
  }

  private async teardownSdk(): Promise<void> {
    const activeSdk = this.sdk;
    this.sdk = null;
    if (!activeSdk) return;

    try {
      await activeSdk.stopAsync();
    } catch {
      // Best-effort drain before destroy().
    }
    try {
      await activeSdk.destroy();
    } catch {
      // Ensure teardown never throws during stop/shutdown.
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
