export type MissionPhase = "ready" | "playing" | "complete";

export interface MissionState {
  phase: MissionPhase;
  energy: number;
}

export const MISSION_CHARGE_DURATION_SECONDS = 90;
export const MAX_MISSION_DELTA_SECONDS = 0.1;

export function createMissionState(): MissionState {
  return { phase: "ready", energy: 0 };
}

export function startMission(state: MissionState): MissionState {
  if (state.phase !== "ready") return state;
  return { ...state, phase: "playing" };
}

export function advanceMission(
  state: MissionState,
  deltaSeconds: number,
  chargeInputActive: boolean
): MissionState {
  if (
    state.phase !== "playing" ||
    !chargeInputActive ||
    !Number.isFinite(deltaSeconds) ||
    deltaSeconds <= 0
  ) {
    return state;
  }

  const boundedDelta = Math.min(deltaSeconds, MAX_MISSION_DELTA_SECONDS);
  const energy = Math.min(1, state.energy + boundedDelta / MISSION_CHARGE_DURATION_SECONDS);
  const complete = energy >= 1 - 1e-12;
  return {
    phase: complete ? "complete" : "playing",
    energy: complete ? 1 : energy
  };
}

export function replayMission(): MissionState {
  return { phase: "playing", energy: 0 };
}
