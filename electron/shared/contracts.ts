export type SensingStatus =
  | "not-configured"
  | "idle"
  | "discovering-camera"
  | "measuring"
  | "stopping"
  | "error";

export interface PulseReading {
  bpm: number;
  confidence: number | null;
  capturedAt: string;
}

export type DiagnosticStage =
  | "configuration"
  | "camera"
  | "readiness"
  | "acquisition"
  | "shutdown";

export interface SensingDiagnostic {
  stage: DiagnosticStage;
  code: string;
  retryable: boolean;
}

export interface GameSignal {
  available: boolean;
  normalizedIntensity: null;
  confidence: number | null;
  timestamp: number | null;
}

export interface SensingSnapshot {
  status: SensingStatus;
  cameraLabel: string | null;
  reading: PulseReading | null;
  message: string;
  diagnostic: SensingDiagnostic | null;
}

export interface CameraOption {
  id: string;
  label: string;
}

export interface StartResult {
  ok: boolean;
  message: string;
}

export interface PulseQuestBridge {
  listCameras: () => Promise<CameraOption[]>;
  getSnapshot: () => Promise<SensingSnapshot>;
  getGameSignal: () => Promise<GameSignal>;
  startMeasurement: (cameraId?: string) => Promise<StartResult>;
  stopMeasurement: () => Promise<StartResult>;
  onSnapshot: (callback: (snapshot: SensingSnapshot) => void) => () => void;
}

export const INITIAL_SNAPSHOT: SensingSnapshot = {
  status: "not-configured",
  cameraLabel: null,
  reading: null,
  message: "SmartSpectra adapter is not connected yet.",
  diagnostic: null
};