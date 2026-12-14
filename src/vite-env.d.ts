/// <reference types="vite/client" />
import type { PulseQuestBridge } from "../electron/shared/contracts";

declare global {
  interface Window {
    pulseQuest: PulseQuestBridge;
  }
}

export {};