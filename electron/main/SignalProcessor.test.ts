import { describe, expect, it } from "vitest";
import { deriveGameSignal, SIGNAL_FRESHNESS_TIMEOUT_MS } from "./SignalProcessor";
import type { PulseReading } from "../shared/contracts";

const now = Date.parse("2026-12-16T12:00:00.000Z");
const freshReading: PulseReading = {
  bpm: 72,
  confidence: 0.8,
  capturedAt: new Date(now).toISOString()
};

describe("deriveGameSignal", () => {
  it("exposes only availability and metadata for a fresh validated reading", () => {
    expect(deriveGameSignal(freshReading, now)).toEqual({
      available: true,
      normalizedIntensity: null,
      confidence: 0.8,
      timestamp: now
    });
  });

  it("expires the signal after twelve seconds without inventing a value", () => {
    expect(deriveGameSignal(freshReading, now + SIGNAL_FRESHNESS_TIMEOUT_MS + 1)).toEqual({
      available: false,
      normalizedIntensity: null,
      confidence: null,
      timestamp: null
    });
  });

  it("keeps a sample fresh through the twelve-second boundary", () => {
    expect(deriveGameSignal(freshReading, now + SIGNAL_FRESHNESS_TIMEOUT_MS).available).toBe(true);
  });

  it("returns unavailable when there is no reading or its metadata is invalid", () => {
    expect(deriveGameSignal(null, now).available).toBe(false);
    expect(deriveGameSignal({ ...freshReading, confidence: null }, now).available).toBe(false);
    expect(deriveGameSignal({ ...freshReading, capturedAt: "invalid" }, now).available).toBe(false);
    expect(deriveGameSignal(freshReading, now - 1).available).toBe(false);
  });

  it("never exposes BPM as normalized intensity", () => {
    const signal = deriveGameSignal(freshReading, now);
    expect(signal).not.toHaveProperty("bpm");
    expect(signal.normalizedIntensity).toBeNull();
  });
});
