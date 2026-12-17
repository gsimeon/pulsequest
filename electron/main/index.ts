import { app, BrowserWindow, ipcMain } from "electron";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { INITIAL_SNAPSHOT, type GameSignal } from "../shared/contracts";
import {
  SHUTDOWN_CLEANUP_TIMEOUT_MS,
  SmartSpectraAdapter
} from "./SmartSpectraAdapter";

let mainWindow: BrowserWindow | null = null;
let isQuitting = false;
let lastGameSignal: GameSignal | null = null;
const sensing = new SmartSpectraAdapter();

function isTrustedSensingSender(event: Electron.IpcMainInvokeEvent): boolean {
  if (!mainWindow || event.sender !== mainWindow.webContents) return false;
  const frameUrl = event.senderFrame?.url;
  if (!frameUrl) return false;
  if (process.env.ELECTRON_RENDERER_URL) {
    return frameUrl === process.env.ELECTRON_RENDERER_URL;
  }
  const packagedUrl = pathToFileURL(join(__dirname, "../renderer/index.html")).href;
  return frameUrl === packagedUrl;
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
    const packagedUrl = pathToFileURL(join(__dirname, "../renderer/index.html")).href;
    if (allowedUrl ? url === allowedUrl : url === packagedUrl) return;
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

ipcMain.handle("sensing:list-cameras", (event) =>
  isTrustedSensingSender(event)
    ? sensing.listCameras()
    : { ok: false, reason: "discovery-failed", message: "Untrusted desktop window.", diagnostic: { stage: "camera", code: "UNTRUSTED_SENDER", retryable: false } }
);
ipcMain.handle("sensing:get-snapshot", (event) =>
  isTrustedSensingSender(event)
    ? sensing.getSnapshot()
    : INITIAL_SNAPSHOT
);
ipcMain.handle("sensing:get-game-signal", (event) =>
  isTrustedSensingSender(event)
    ? sensing.getGameSignal()
    : { available: false, normalizedIntensity: null, confidence: null, timestamp: null }
);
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
  let shutdownTimer: ReturnType<typeof setTimeout>;
  const shutdownTimeout = new Promise<void>((resolve) => {
    shutdownTimer = setTimeout(() => {
      console.error(JSON.stringify({
        scope: "pulsequest.shutdown",
        code: "APP_SHUTDOWN_TIMEOUT",
        cameraCleanupConfirmed: false
      }));
      resolve();
    }, SHUTDOWN_CLEANUP_TIMEOUT_MS);
    shutdownTimer.unref();
  });
  const boundedShutdown = Promise.race([
    shutdown,
    shutdownTimeout
  ]);
  void boundedShutdown
    .catch(() => {
      console.error(JSON.stringify({
        scope: "pulsequest.shutdown",
        code: "APP_SHUTDOWN_FAILED",
        cameraCleanupConfirmed: false
      }));
    })
    .finally(() => {
      clearTimeout(shutdownTimer);
      app.quit();
    });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});