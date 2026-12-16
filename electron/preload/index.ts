import { contextBridge, ipcRenderer } from "electron";
import type { GameSignal, PulseQuestBridge, SensingSnapshot } from "../shared/contracts";

const bridge: PulseQuestBridge = {
  listCameras: () => ipcRenderer.invoke("sensing:list-cameras"),
  getSnapshot: () => ipcRenderer.invoke("sensing:get-snapshot"),
  getGameSignal: () => ipcRenderer.invoke("sensing:get-game-signal"),
  onGameSignal: (callback: (signal: GameSignal) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, signal: GameSignal) => {
      callback(signal);
    };
    ipcRenderer.on("sensing:game-signal", listener);
    return () => {
      ipcRenderer.removeListener("sensing:game-signal", listener);
    };
  },
  startMeasurement: (cameraId?: string) => ipcRenderer.invoke("sensing:start", cameraId),
  stopMeasurement: () => ipcRenderer.invoke("sensing:stop"),
  onSnapshot: (callback: (snapshot: SensingSnapshot) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, snapshot: SensingSnapshot) => {
      callback(snapshot);
    };
    ipcRenderer.on("sensing:snapshot", listener);
    return () => {
      ipcRenderer.removeListener("sensing:snapshot", listener);
    };
  }
};

contextBridge.exposeInMainWorld("pulseQuest", bridge);