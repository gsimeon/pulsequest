import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import type { GameSignal } from "../shared/contracts";
import { SmartSpectraAdapter } from "./SmartSpectraAdapter";

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let lastGameSignal: GameSignal | null = null;
const sensing = new SmartSpectraAdapter();

function isTrustedSensingSender(event: Electron.IpcMainInvokeEvent): boolean {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  const frameUrl = event.senderFrame?.url;
  if (!frameUrl) return false;
  if (process.env.ELECTRON_RENDERER_URL) {
    return frameUrl.startsWith(process.env.ELECTRON_RENDERER_URL);
  }
  return frameUrl.startsWith("file://");
}

function publishGameSignal() {
  const signal = sensing.getGameSignal();
  if (
    lastGameSignal &&
    lastGameSignal.available === signal.available &&
    lastGameSignal.normalizedIntensity === signal.normalizedIntensity &&
    lastGameSignal.confidence === signal.confidence &&
    lastGameSignal.timestamp === signal.timestamp
  ) {
    return;
  }

  lastGameSignal = signal;
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("sensing:game-signal", signal);
  }
}

sensing.subscribe((snapshot) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("sensing:snapshot", snapshot);
  }
  publishGameSignal();
});
const gameSignalExpiryTimer = setInterval(publishGameSignal, 1000);
gameSignalExpiryTimer.unref();

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 760,
    minHeight: 640,
    backgroundColor: "#f5f4fb",
    title: "PulseQuest",
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const allowedUrl = process.env.ELECTRON_RENDERER_URL;
    if (allowedUrl ? url.startsWith(allowedUrl) : url.startsWith("file://")) return;
    event.preventDefault();
  });
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.session.setPermissionRequestHandler(
    (_webContents, _permission, callback) => callback(false)
  );

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(__dirname, "../renderer/index.html"));
  }
}

ipcMain.handle("sensing:list-cameras", () => sensing.listCameras());
ipcMain.handle("sensing:get-snapshot", () => sensing.getSnapshot());
ipcMain.handle("sensing:get-game-signal", () => sensing.getGameSignal());
ipcMain.handle("sensing:start", async (event, cameraId?: unknown) => {
  if (!isTrustedSensingSender(event)) return { ok: false, message: "Untrusted desktop window." };
  return sensing.start(typeof cameraId === "string" && cameraId.length > 0 ? cameraId : undefined);
});
ipcMain.handle("sensing:stop", async (event) => {
  if (!isTrustedSensingSender(event)) return { ok: false, message: "Untrusted desktop window." };
  return sensing.stop();
});

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", (event) => {
  if (isQuitting) return;
  event.preventDefault();
  isQuitting = true;
  clearInterval(gameSignalExpiryTimer);
  const shutdown = sensing.destroy();
  const boundedShutdown = Promise.race([
    shutdown,
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 20_000);
      timer.unref();
    })
  ]);
  void boundedShutdown.finally(() => {
    app.quit();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});