import type { GameSignal, PulseReading } from "../shared/contracts";

export const SIGNAL_FRESHNESS_TIMEOUT_MS = 12_000;

const unavailableSignal: GameSignal = {
  available: false,
  normalizedIntensity: null,
  confidence: null,
  timestamp: null
};

export function deriveGameSignal(reading: PulseReading | null, nowMs = Date.now()): GameSignal {
  if (!reading || !Number.isFinite(nowMs)) return unavailableSignal;

  const timestamp = Date.parse(reading.capturedAt);
  const confidence = reading.confidence;
  if (
    !Number.isFinite(timestamp) ||
    timestamp > nowMs ||
    nowMs - timestamp > SIGNAL_FRESHNESS_TIMEOUT_MS ||
    typeof confidence !== "number" ||
    !Number.isFinite(confidence) ||
    confidence < 0 ||
    confidence > 1
  ) {
    return unavailableSignal;
  }

  return {
    available: true,
    normalizedIntensity: null,
    confidence,
    timestamp
  };
}
