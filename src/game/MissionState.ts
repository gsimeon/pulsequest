export type MissionPhase = "ready" | "playing" | "complete";

export interface MissionState {
  phase: MissionPhase;
  energy: number;
}

export interface MissionStage {
  id: "dormant" | "stirring" | "radiant" | "awakened";
  label: string;
  shortLabel: string;
  threshold: number;
}

export const MISSION_STAGES: readonly MissionStage[] = [
  { id: "dormant", label: "Dormant", shortLabel: "I", threshold: 0 },
  { id: "stirring", label: "Stirring", shortLabel: "II", threshold: 1 / 3 },
  { id: "radiant", label: "Radiant", shortLabel: "III", threshold: 2 / 3 },
  { id: "awakened", label: "Awakened", shortLabel: "IV", threshold: 1 }
];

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

export function getMissionStage(state: MissionState): MissionStage {
  if (state.phase === "complete" || state.energy >= 1) return MISSION_STAGES[3];
  if (state.energy >= MISSION_STAGES[2].threshold) return MISSION_STAGES[2];
  if (state.energy >= MISSION_STAGES[1].threshold) return MISSION_STAGES[1];
  return MISSION_STAGES[0];
}
