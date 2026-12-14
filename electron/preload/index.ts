import { contextBridge, ipcRenderer } from "electron";
import type { PulseQuestBridge, SensingSnapshot } from "../shared/contracts";

const bridge: PulseQuestBridge = {
  getSnapshot: () => ipcRenderer.invoke("sensing:get-snapshot"),
  startMeasurement: () => ipcRenderer.invoke("sensing:start"),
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