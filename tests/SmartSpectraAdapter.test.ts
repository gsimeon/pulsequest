import { describe, expect, it, vi } from "vitest";
import {
  breathingMetrics,
  cardioMetrics,
  CameraSelection,
  MetricState,
  MetricType,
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
    expect(adapter.getSnapshot().status).toBe("error");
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

    expect(adapter.listCameras()).toEqual([
      { id: "cam-win-0", label: "Integrated Webcam" },
      { id: "cam-win-1", label: "USB Studio Cam" }
    ]);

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

    fake.emit("metricStatus", [
      {
        metric: MetricType.PULSE_RATE,
        state: MetricState.kNeedsAction,
        validation: { code: ValidationCode.kNoFaceFound, hint: "" }
      }
    ], 1_700_000_000_500_000);
    expect(adapter.getSnapshot().message).toContain("No face found");
    expect(adapter.getSnapshot().reading).toBeNull();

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

  it("handles SDK errors and releases resources on destroy", async () => {
    const fake = createFakeSdk();
    const adapter = new SmartSpectraAdapter({
      getApiKey: () => "test-key",
      availableCameras: () => [
        { id: "cam-0", name: "USB Camera", facing: "unknown", lensType: "unknown" }
      ],
      createSdk: () => fake.sdk
    });

    await adapter.start();
    fake.emit("error", SmartSpectraErrorCode.kAuthenticationFailed, "invalid key", false);

    expect(adapter.getSnapshot().status).toBe("error");
    expect(adapter.getSnapshot().reading).toBeNull();
    expect(adapter.getSnapshot().message).toContain("authentication failed");

    await adapter.destroy();
    expect(fake.sdk.stopAsync).toHaveBeenCalledTimes(1);
    expect(fake.sdk.destroy).toHaveBeenCalledTimes(1);
  });
});
