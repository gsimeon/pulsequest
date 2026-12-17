import { describe, expect, it } from "vitest";
import {
  advanceMission,
  createMissionState,
  getMissionStage,
  MAX_MISSION_DELTA_SECONDS,
  MISSION_CHARGE_DURATION_SECONDS,
  MISSION_STAGES,
  replayMission,
  startMission
} from "./MissionState";

describe("mission state", () => {
  it("starts in ready state and only advances after the player begins", () => {
    const ready = createMissionState();
    expect(ready).toEqual({ phase: "ready", energy: 0 });
    expect(advanceMission(ready, 0.1, true)).toBe(ready);
    expect(startMission(ready)).toEqual({ phase: "playing", energy: 0 });
  });

  it("charges only while a fresh signal or manual input is active", () => {
    const playing = startMission(createMissionState());
    expect(advanceMission(playing, 0.1, false)).toBe(playing);
    const charged = advanceMission(playing, 0.1, true);
    expect(charged.energy).toBeCloseTo(0.1 / 90);
    expect(advanceMission(charged, 0.5, false)).toBe(charged);
  });

  it("caps a long frame delta to prevent background-tab progress jumps", () => {
    const playing = startMission(createMissionState());
    expect(advanceMission(playing, 10, true).energy).toBeCloseTo(
      MAX_MISSION_DELTA_SECONDS / MISSION_CHARGE_DURATION_SECONDS
    );
  });

  it("completes at full energy and never exceeds the bound", () => {
    const playing = { phase: "playing" as const, energy: 0.999 };
    const complete = advanceMission(playing, 0.1, true);
    expect(complete.phase).toBe("complete");
    expect(complete.energy).toBe(1);
    expect(advanceMission(complete, 0.1, true)).toBe(complete);
  });

  it("reaches completion after 90 seconds of active charging", () => {
    let mission = startMission(createMissionState());
    for (let frame = 0; frame < 900; frame += 1) {
      mission = advanceMission(mission, 0.1, true);
    }

    expect(mission).toEqual({ phase: "complete", energy: 1 });
  });

  it("replays from zero without relying on sensor state", () => {
    expect(replayMission()).toEqual({ phase: "playing", energy: 0 });
  });

  it("returns stable awakening stages at the mission thresholds", () => {
    expect(getMissionStage(createMissionState()).id).toBe("dormant");
    expect(getMissionStage({ phase: "playing", energy: 1 / 3 }).id).toBe("stirring");
    expect(getMissionStage({ phase: "playing", energy: 2 / 3 }).id).toBe("radiant");
    expect(getMissionStage({ phase: "complete", energy: 1 }).id).toBe("awakened");
    expect(MISSION_STAGES).toHaveLength(4);
  });
});
