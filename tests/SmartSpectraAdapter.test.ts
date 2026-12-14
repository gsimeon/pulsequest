import { describe, expect, it, vi } from "vitest";
import {
  CameraSelection,
  MetricType,
  SmartSpectraErrorCode,
  ValidationCode
} from "@smartspectra/node-sdk";
import {
  extractPulseReading,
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

  it("rejects low-confidence or unstable readings", () => {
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

  it("rejects invalid or zero BPM payloads", () => {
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

  it("configures telemetry opt-out, pulse rate metric, and camera by discovered ID", async () => {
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
        requestedMetrics: [MetricType.PULSE_RATE],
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

    fake.emit("validationStatus", ValidationCode.kTooDark, 1_700_000_001_000_000, "Scene too dark");
    expect(adapter.getSnapshot().reading).toBeNull();
    expect(adapter.getSnapshot().message).toBe("Scene too dark");

    await adapter.stop();
    expect(fake.sdk.stopAsync).toHaveBeenCalledTimes(1);
    expect(fake.sdk.destroy).toHaveBeenCalledTimes(1);
    expect(adapter.getSnapshot().status).toBe("idle");
    expect(snapshots.length).toBeGreaterThan(0);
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
