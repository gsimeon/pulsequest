import { describe, expect, it, vi } from "vitest";
import {
  breathingMetrics,
  cardioMetrics,
  CameraSelection,
  MetricState,
  MetricType,
  ProcessingStatus,
  SmartSpectraErrorCode,
  ValidationCode
} from "@smartspectra/node-sdk";
import {
  extractPulseReading,
  MAX_PULSE_BPM,
  MIN_PULSE_BPM,
  SmartSpectraAdapter,
  type SmartSpectraSessionLike
} from "../electron/main/SmartSpectraAdapter";

function createFakeSdk() {
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const sdk: SmartSpectraSessionLike = {
    on: vi.fn((event: string, cb: (...args: unknown[]) => void) => {
      handlers.set(event, cb);
      return sdk;
    }),
    useCamera: vi.fn(() => sdk),
    checkDeviceReadiness: vi.fn(async () => ({
      verdict: "ready",
      reason: "Device is ready."
    })),
    start: vi.fn(),
    stopAsync: vi.fn(async () => undefined),
    destroy: vi.fn(async () => undefined)
  };
  return {
    sdk,
    emit(event: string, ...args: unknown[]) {
      const handler = handlers.get(event);
      if (!handler) throw new Error(`Missing handler for ${event}`);
      handler(...args);
    }
  };
}

describe("extractPulseReading", () => {
  it("extracts and normalizes a valid stable reading", () => {
    const result = extractPulseReading({
      cardio: {
        pulseRate: [
          {
            value: 72.4,
            confidence: 65,
            stable: true,
            timestamp: 1_700_000_000_000_000
          }
        ]
      }
    });

    expect(result).toEqual({
      ok: true,
      reading: {
        bpm: 72,
        confidence: 0.65,
        capturedAt: new Date(1_700_000_000_000).toISOString()
      }
    });
  });

  it("rejects readings outside the documented 40-110 BPM operating range", () => {
    expect(
      extractPulseReading({
        cardio: {
          pulseRate: [{ value: MIN_PULSE_BPM - 1, confidence: 85, stable: true }]
        }
      })
    ).toEqual({
      ok: false,
      reason: "out-of-range",
      bpm: MIN_PULSE_BPM - 1
    });

    expect(
      extractPulseReading({
        cardio: {
          pulseRate: [{ value: MAX_PULSE_BPM + 5, confidence: 85, stable: true }]
        }
      })
    ).toEqual({
      ok: false,
      reason: "out-of-range",
      bpm: MAX_PULSE_BPM + 5
    });
  });

  it("accepts the documented operating-range boundaries", () => {
    for (const bpm of [MIN_PULSE_BPM, MAX_PULSE_BPM]) {
      const result = extractPulseReading({
        cardio: { pulseRate: [{ value: bpm, confidence: 40, stable: true }] }
      });
      expect(result.ok).toBe(true);
    }
  });

  it("rejects missing stability metadata", () => {
    expect(
      extractPulseReading({
        cardio: { pulseRate: [{ value: 72, confidence: 90 }] }
      })
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("rejects low-confidence and unstable readings", () => {
    expect(
      extractPulseReading({
        cardio: {
          pulseRate: [{ value: 78, confidence: 35, stable: false }]
        }
      })
    ).toEqual({
      ok: false,
      reason: "low-confidence",
      confidencePercent: 35
    });

    expect(
      extractPulseReading({
        cardio: {
          pulseRate: [{ value: 78, confidence: 55, stable: false }]
        }
      })
    ).toEqual({
      ok: false,
      reason: "low-confidence",
      confidencePercent: 55
    });
  });

  it("rejects invalid BPM or confidence values", () => {
    expect(
      extractPulseReading({
        cardio: {
          pulseRate: [{ value: 0, confidence: 80, stable: true }]
        }
      })
    ).toEqual({ ok: false, reason: "invalid" });

    expect(
      extractPulseReading({
        cardio: {
          pulseRate: [{ value: Number.NaN, confidence: 80, stable: true }]
        }
      })
    ).toEqual({ ok: false, reason: "invalid" });

    expect(
      extractPulseReading({
        cardio: {
          pulseRate: [{ value: 72, confidence: 120, stable: true }]
        }
      })
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("reports empty when pulse data is missing", () => {
    expect(extractPulseReading({})).toEqual({ ok: false, reason: "empty" });
    expect(extractPulseReading({ cardio: {} })).toEqual({ ok: false, reason: "empty" });
    expect(extractPulseReading({ cardio: { pulseRate: [] } })).toEqual({ ok: false, reason: "empty" });
  });
});

describe("SmartSpectraAdapter", () => {
  it("fails cleanly when PRESAGE_API_KEY is missing", async () => {
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => ""
    });

    expect(adapter.getSnapshot().status).toBe("not-configured");
    const result = await adapter.start();

    expect(result.ok).toBe(false);
    expect(adapter.getSnapshot().status).toBe("not-configured");
    expect(adapter.getSnapshot().reading).toBeNull();
  });

  it("fails cleanly when no cameras are discovered", async () => {
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => []
    });

    const result = await adapter.start();
    expect(result.ok).toBe(false);
    expect(adapter.getSnapshot().status).toBe("error");
    expect(adapter.getSnapshot().message).toContain("No camera detected");
  });

  it("lists cameras and selects an explicitly chosen camera ID", async () => {
    const fake = createFakeSdk();
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => [
        { id: "cam-win-0", name: "Integrated Webcam", facing: "unknown", lensType: "unknown" },
        { id: "cam-win-1", name: "USB Studio Cam", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => fake.sdk
    });

    expect(adapter.listCameras()).toEqual({
      ok: true,
      cameras: [
        { id: "cam-win-0", label: "Integrated Webcam" },
        { id: "cam-win-1", label: "USB Studio Cam" }
      ]
    });

    const selectedStart = await adapter.start("cam-win-1");
    expect(selectedStart.ok).toBe(true);
    expect(fake.sdk.useCamera).toHaveBeenCalledWith(CameraSelection.byId("cam-win-1"));
    expect(adapter.getSnapshot().cameraLabel).toBe("USB Studio Cam");
    await adapter.stop();

    const missingStart = await adapter.start("cam-missing");
    expect(missingStart.ok).toBe(false);
    expect(adapter.getSnapshot().status).toBe("error");
    expect(adapter.getSnapshot().message).toContain("no longer available");
  });

  it("reports readiness as a separate progress state", async () => {
    const fake = createFakeSdk();
    const ready = { verdict: "ready" as const, reason: "Device is ready." };
    let resolveReadiness!: (result: typeof ready) => void;
    const readiness = new Promise<typeof ready>((resolve) => {
      resolveReadiness = resolve;
    });
    fake.sdk.checkDeviceReadiness = vi.fn(() => readiness);
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => [
        { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => fake.sdk
    });

    const starting = adapter.start();
    await vi.waitFor(() => {
      expect(adapter.getSnapshot().status).toBe("checking-readiness");
    });
    expect(adapter.getSnapshot().message).toContain("Checking device readiness");

    resolveReadiness(ready);
    expect((await starting).ok).toBe(true);
    await adapter.stop();
  });

  it("cancels a pending readiness call and does not start acquisition", async () => {
    const fake = createFakeSdk();
    fake.sdk.checkDeviceReadiness = vi.fn(() => new Promise(() => undefined));
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      readinessTimeoutMs: 250,
      cleanupTimeoutMs: 250,
      availableCameras: () => [
        { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => fake.sdk
    });

    const starting = adapter.start();
    await vi.waitFor(() => {
      expect(adapter.getSnapshot().status).toBe("checking-readiness");
    });

    const stopping = await adapter.stop();
    expect(stopping.ok).toBe(true);
    const startResult = await starting;
    expect(startResult.ok).toBe(false);
    expect(startResult.message).toContain("cancelled");
    expect(fake.sdk.start).not.toHaveBeenCalled();
    expect(fake.sdk.stopAsync).toHaveBeenCalledTimes(1);
    expect(fake.sdk.destroy).toHaveBeenCalledTimes(1);
  });

  it("times out readiness without leaving the adapter in a measuring state", async () => {
    const fake = createFakeSdk();
    fake.sdk.checkDeviceReadiness = vi.fn(() => new Promise(() => undefined));
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      readinessTimeoutMs: 25,
      cleanupTimeoutMs: 25,
      availableCameras: () => [
        { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => fake.sdk
    });

    const result = await adapter.start();
    expect(result.ok).toBe(false);
    expect(adapter.getSnapshot().status).toBe("error");
    expect(adapter.getSnapshot().diagnostic).toMatchObject({
      stage: "readiness",
      code: "PREFLIGHT_TIMEOUT",
      retryable: true
    });
    expect(fake.sdk.start).not.toHaveBeenCalled();
  });

  it("distinguishes no cameras from camera discovery failures", () => {
    const noCameras = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => []
    });
    const discoveryFailure = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => {
        throw new Error("private SDK detail");
      }
    });

    expect(noCameras.listCameras()).toMatchObject({
      ok: false,
      reason: "no-cameras",
      diagnostic: { stage: "camera", code: "CAMERA_NOT_FOUND", retryable: true }
    });
    const discoveryResult = discoveryFailure.listCameras();
    expect(discoveryResult).toMatchObject({
      ok: false,
      reason: "discovery-failed",
      diagnostic: { stage: "camera", code: "CAMERA_DISCOVERY_FAILED", retryable: true }
    });
    expect(JSON.stringify(discoveryResult)).not.toContain("private SDK detail");
  });

  it("ignores callbacks from a previous session after restarting", async () => {
    const first = createFakeSdk();
    const second = createFakeSdk();
    const sessions = [first.sdk, second.sdk];
    let sessionIndex = 0;
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => [
        { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => sessions[sessionIndex++] ?? second.sdk,
      decodeMetrics: () => ({
        cardio: {
          pulseRate: [{ value: 72, confidence: 80, stable: true }]
        }
      })
    });

    await adapter.start();
    await adapter.stop();
    await adapter.start();
    const activeMessage = adapter.getSnapshot().message;

    first.emit("metrics", Buffer.from([]), 1_700_000_000_000_000);
    first.emit("error", SmartSpectraErrorCode.kNetworkError, "late error", true);

    expect(adapter.getSnapshot().status).toBe("measuring");
    expect(adapter.getSnapshot().reading).toBeNull();
    expect(adapter.getSnapshot().message).toBe(activeMessage);
    expect(second.sdk.stopAsync).not.toHaveBeenCalled();
    await adapter.stop();
  });

  it("configures telemetry opt-out, readiness metrics, and camera by discovered ID", async () => {
    const fake = createFakeSdk();
    const createSdk = vi.fn(() => fake.sdk);

    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => [
        { id: "cam-win-0", name: "Integrated Webcam", facing: "unknown", lensType: "unknown" }
      ],
      createSdk,
      decodeMetrics: () => ({
        cardio: {
          pulseRate: [{ value: 68.7, confidence: 72, stable: true, timestamp: 1_700_000_000_000_000 }]
        }
      })
    });

    const snapshots: string[] = [];
    adapter.subscribe((snap) => snapshots.push(`${snap.status}:${snap.reading?.bpm ?? "none"}`));

    const startRes = await adapter.start();
    expect(startRes.ok).toBe(true);
    expect(createSdk).toHaveBeenCalledWith(
      expect.objectContaining({
        apiKey: "test-key",
        requestedMetrics: [...breathingMetrics, ...cardioMetrics],
        enableTelemetry: false
      })
    );
    expect(fake.sdk.useCamera).toHaveBeenCalledWith(CameraSelection.byId("cam-win-0"));
    expect(fake.sdk.start).toHaveBeenCalledTimes(1);
    expect(adapter.getSnapshot().cameraLabel).toBe("Integrated Webcam");

    fake.emit("metrics", Buffer.from([]), 1_700_000_000_000_000);
    expect(adapter.getSnapshot().reading).toEqual({
      bpm: 69,
      confidence: 0.72,
      capturedAt: new Date(1_700_000_000_000).toISOString()
    });
    expect(adapter.getGameSignal(1_700_000_000_000)).toEqual({
      available: true,
      normalizedIntensity: null,
      confidence: 0.72,
      timestamp: 1_700_000_000_000
    });

    fake.emit("metricStatus", [
      {
        metric: MetricType.PULSE_RATE,
        state: MetricState.kNeedsAction,
        validation: { code: ValidationCode.kNoFaceFound, hint: "" }
      }
    ], 1_700_000_000_500_000);
    expect(adapter.getSnapshot().message).toContain("No face found");
    expect(adapter.getSnapshot().reading).toBeNull();
    expect(adapter.getGameSignal(1_700_000_000_500).available).toBe(false);

    fake.emit("validationStatus", ValidationCode.kTooDark, 1_700_000_001_000_000, "Scene too dark");
    expect(adapter.getSnapshot().reading).toBeNull();
    expect(adapter.getSnapshot().message).toBe("Scene too dark");

    await adapter.stop();
    expect(fake.sdk.stopAsync).toHaveBeenCalledTimes(1);
    expect(fake.sdk.destroy).toHaveBeenCalledTimes(1);
    expect(adapter.getSnapshot().status).toBe("idle");
    expect(snapshots.length).toBeGreaterThan(0);
  });

  it.each(["blocked", "inconclusive"] as const)(
    "does not start acquisition when readiness is %s",
    async (verdict) => {
      const fake = createFakeSdk();
      fake.sdk.checkDeviceReadiness = vi.fn(async () => ({
        verdict,
        reason: "Readiness could not be established."
      }));
      const adapter = new SmartSpectraAdapter({
        getApiKey: () => "test-key",
        availableCameras: () => [
          { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
        ],
        createSdk: () => fake.sdk
      });

      const result = await adapter.start();

      expect(result.ok).toBe(false);
      expect(fake.sdk.start).not.toHaveBeenCalled();
      expect(fake.sdk.destroy).toHaveBeenCalledTimes(1);
      expect(adapter.getSnapshot().message).toContain(`preflight did not pass (${verdict})`);
      expect(adapter.getSnapshot().diagnostic).toEqual({
        stage: "readiness",
        code: `PREFLIGHT_${verdict.toUpperCase()}`,
        retryable: verdict === "inconclusive"
      });
    }
  );

  it("clears readings on malformed payloads and out-of-range BPM", async () => {
    const fake = createFakeSdk();
    let mode: "valid" | "malformed" | "out-of-range" | "empty" = "valid";

    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => [
        { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => fake.sdk,
      decodeMetrics: () => {
        if (mode === "malformed") {
          throw new Error("corrupt protobuf");
        }
        if (mode === "out-of-range") {
          return {
            cardio: {
              pulseRate: [{ value: 155, confidence: 88, stable: true }]
            }
          };
        }
        if (mode === "empty") {
          return { cardio: { pulseRate: [] } };
        }
        return {
          cardio: {
            pulseRate: [{ value: 74, confidence: 80, stable: true }]
          }
        };
      }
    });

    await adapter.start();

    fake.emit("metrics", Buffer.from([]), 1_700_000_000_000_000);
    expect(adapter.getSnapshot().reading?.bpm).toBe(74);

    mode = "empty";
    fake.emit("metrics", Buffer.from([]), 1_700_000_001_000_000);
    expect(adapter.getSnapshot().reading).toBeNull();
    expect(adapter.getSnapshot().message).toContain("Waiting for a valid pulse");

    mode = "out-of-range";
    fake.emit("metrics", Buffer.from([]), 1_700_000_001_500_000);
    expect(adapter.getSnapshot().reading).toBeNull();
    expect(adapter.getSnapshot().message).toContain("40-110 BPM");

    mode = "malformed";
    fake.emit("metrics", Buffer.from([]), 1_700_000_002_500_000);
    expect(adapter.getSnapshot().reading).toBeNull();
    expect(adapter.getSnapshot().message).toContain("malformed metrics payload");

    await adapter.stop();
  });

  it("reports SDK construction failures as redacted configuration diagnostics", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => [
        { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => {
        throw Object.assign(new Error("PRESAGE_API_KEY=test-key"), {
          code: SmartSpectraErrorCode.kConfigurationFailed,
          retryable: false
        });
      }
    });

    const result = await adapter.start();

    expect(result.ok).toBe(false);
    expect(result.message).not.toContain("test-key");
    expect(adapter.getSnapshot().diagnostic).toEqual({
      stage: "configuration",
      code: String(SmartSpectraErrorCode.kConfigurationFailed),
      retryable: false
    });
    const diagnostic = JSON.parse(log.mock.calls[0]?.[0] as string) as { detail: string };
    expect(diagnostic.detail).not.toContain("test-key");
    expect(diagnostic.detail).toContain("[REDACTED]");
    log.mockRestore();
  });

  it("preserves late SDK error details after a processing failure and releases resources", async () => {
    const fake = createFakeSdk();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => [
        { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => fake.sdk
    });

    await adapter.start();
    fake.emit("processingStatus", ProcessingStatus.kError);
    fake.emit("error", SmartSpectraErrorCode.kNetworkError, "service unavailable", true);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(adapter.getSnapshot().diagnostic).toEqual({
      stage: "acquisition",
      code: String(SmartSpectraErrorCode.kNetworkError),
      retryable: true
    });
    expect(adapter.getSnapshot().message).toContain("Restore network access");
    expect(fake.sdk.stopAsync).toHaveBeenCalledTimes(1);
    expect(fake.sdk.destroy).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(2);
    log.mockRestore();
  });

  it("handles SDK errors and releases resources on destroy", async () => {
    const fake = createFakeSdk();
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => [
        { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => fake.sdk
    });

    await adapter.start();
    fake.emit("error", SmartSpectraErrorCode.kAuthenticationFailed, "Authorization failed for test-key", false);
    await new Promise(resolve => setTimeout(resolve, 0));

    expect(adapter.getSnapshot().status).toBe("error");
    expect(adapter.getSnapshot().reading).toBeNull();
    expect(adapter.getSnapshot().message).toContain("authentication failed");
    expect(adapter.getSnapshot().message).not.toContain("test-key");
    expect(adapter.getSnapshot().diagnostic).toEqual({
      stage: "acquisition",
      code: String(SmartSpectraErrorCode.kAuthenticationFailed),
      retryable: false
    });
    expect(fake.sdk.stopAsync).toHaveBeenCalledTimes(1);
    expect(fake.sdk.destroy).toHaveBeenCalledTimes(1);

    await adapter.destroy();
    expect(fake.sdk.stopAsync).toHaveBeenCalledTimes(1);
    expect(fake.sdk.destroy).toHaveBeenCalledTimes(1);
    const diagnostic = JSON.parse(log.mock.calls[0]?.[0] as string) as {
      stage: string;
      sdkVersion: string;
      cameraInitialized: boolean;
      detail: string;
    };
    expect(diagnostic).toMatchObject({
      stage: "acquisition",
      sdkVersion: "3.6.0-rc.3",
      cameraInitialized: true
    });
    expect(diagnostic.detail).toContain("[REDACTED]");
    expect(diagnostic.detail).not.toContain("test-key");
    log.mockRestore();
  });

  it("reports cleanup failures instead of claiming the camera was released", async () => {
    const fake = createFakeSdk();
    fake.sdk.stopAsync = vi.fn(async () => {
      throw new Error("native stop failed");
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => [
        { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => fake.sdk
    });

    await adapter.start();
    const result = await adapter.stop();

    expect(result.ok).toBe(false);
    expect(result.message).toContain("could not be fully released");
    expect(adapter.getSnapshot().diagnostic).toMatchObject({
      stage: "shutdown",
      code: "SDK_RELEASE_FAILED"
    });
    expect(fake.sdk.destroy).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalled();
    log.mockRestore();
  });
});
