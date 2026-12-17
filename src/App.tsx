import { lazy, Suspense, useEffect, useState } from "react";
import {
  Activity,
  Camera,
  Check,
  CircleHelp,
  Compass,
  Play,
  RotateCcw,
  ShieldCheck,
  Signal,
  Square
} from "lucide-react";
import {
  INITIAL_SNAPSHOT,
  type CameraDiscoveryResult,
  type GameSignal,
  type SensingSnapshot
} from "../electron/shared/contracts";
import {
  createMissionState,
  getMissionStage,
  MISSION_STAGES,
  replayMission,
  startMission,
  type MissionState
} from "./game/MissionState";

const LivingCoreScene = lazy(() => import("./game/LivingCoreScene"));

const unavailableSignal: GameSignal = {
  available: false,
  normalizedIntensity: null,
  confidence: null,
  timestamp: null
};

function getSensorStageLabel(
  status: SensingSnapshot["status"],
  cameraDiscovery: CameraDiscoveryResult | null,
  signalAvailable: boolean
): string {
  if (status === "measuring") return signalAvailable ? "Valid signal received" : "Measuring · waiting for signal";
  if (status === "checking-readiness") return "Checking readiness";
  if (status === "discovering-camera") return "Camera found · connecting";
  if (status === "stopping") return "Camera stopping";
  if (status === "error") return "Needs attention";
  if (cameraDiscovery?.ok) return "Camera discovered";
  if (status === "idle") return "Ready";
  if (status === "not-configured") return "Sensor not configured";
  return "Setup pending";
}

function useReducedMotion() {
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const updatePreference = () => setReducedMotion(preference.matches);
    updatePreference();
    preference.addEventListener("change", updatePreference);
    return () => preference.removeEventListener("change", updatePreference);
  }, []);

  return reducedMotion;
}

export default function App() {
  const [snapshot, setSnapshot] = useState<SensingSnapshot>(INITIAL_SNAPSHOT);
  const [gameSignal, setGameSignal] = useState<GameSignal>(unavailableSignal);
  const [cameraDiscovery, setCameraDiscovery] = useState<CameraDiscoveryResult | null>(null);
  const [selectedCameraId, setSelectedCameraId] = useState("");
  const [cameraConsent, setCameraConsent] = useState(false);
  const [sensorSetupOpen, setSensorSetupOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [manualHeld, setManualHeld] = useState(false);
  const [mission, setMission] = useState<MissionState>(createMissionState);
  const reducedMotion = useReducedMotion();
  const cameras = cameraDiscovery?.ok ? cameraDiscovery.cameras : [];
  const isTransitioning =
    snapshot.status === "discovering-camera" ||
    snapshot.status === "checking-readiness" ||
    snapshot.status === "stopping";
  const isMeasuring = snapshot.status === "measuring";
  const chargeInputActive =
    mission.phase === "playing" && (gameSignal.available || manualHeld);
  const missionStage = getMissionStage(mission);
  const inputMode =
    mission.phase === "complete"
      ? "Mission complete"
      : mission.phase !== "playing"
        ? "Ready · choose how to begin"
        : manualHeld
          ? "Manual charging"
          : gameSignal.available
            ? "Sensor-assisted charging"
            : "Paused · waiting for input";

  useEffect(() => {
    let active = true;
    const removeSnapshotListener = window.pulseQuest.onSnapshot((nextSnapshot) => {
      if (active) setSnapshot(nextSnapshot);
    });
    const removeSignalListener = window.pulseQuest.onGameSignal((nextSignal) => {
      if (active) setGameSignal(nextSignal);
    });

    window.pulseQuest.getSnapshot().then((nextSnapshot) => {
      if (active) setSnapshot(nextSnapshot);
    }).catch(() => {
      if (active) {
        setSnapshot({
          ...INITIAL_SNAPSHOT,
          status: "error",
          message: "Could not read sensing status from the desktop process. Manual play is still available."
        });
      }
    });
    window.pulseQuest.getGameSignal().then((nextSignal) => {
      if (active) setGameSignal(nextSignal);
    }).catch(() => {
      if (active) {
        setSnapshot((current) => ({
          ...current,
          message: "Could not read the sensor signal state. Manual play remains available."
        }));
      }
    });

    return () => {
      active = false;
      removeSnapshotListener();
      removeSignalListener();
    };
  }, []);

  useEffect(() => {
    if (mission.phase !== "playing") {
      setManualHeld(false);
      return;
    }

    const isEditableTarget = (target: EventTarget | null) =>
      target instanceof HTMLElement &&
      (target.matches("input, select, textarea") || target.isContentEditable);

    const holdWithSpace = (event: KeyboardEvent) => {
      if (event.code !== "Space" || isEditableTarget(event.target)) return;
      event.preventDefault();
      setManualHeld(true);
    };
    const releaseWithSpace = (event: KeyboardEvent) => {
      if (event.code !== "Space") return;
      setManualHeld(false);
    };
    const releaseManualHold = () => setManualHeld(false);

    window.addEventListener("keydown", holdWithSpace);
    window.addEventListener("keyup", releaseWithSpace);
    window.addEventListener("blur", releaseManualHold);
    return () => {
      window.removeEventListener("keydown", holdWithSpace);
      window.removeEventListener("keyup", releaseWithSpace);
      window.removeEventListener("blur", releaseManualHold);
    };
  }, [mission.phase]);

  async function refreshCameras() {
    try {
      const result = await window.pulseQuest.listCameras();
      setCameraDiscovery(result);
      if (!result.ok) {
        setSelectedCameraId("");
        return;
      }

      setSelectedCameraId((current) => {
        if (current && result.cameras.some((camera) => camera.id === current)) return current;
        return result.cameras[0]?.id ?? "";
      });
    } catch {
      setSelectedCameraId("");
      setCameraDiscovery({
        ok: false,
        reason: "discovery-failed",
        message: "Could not contact the desktop sensing process. Restart PulseQuest if this continues.",
        diagnostic: {
          stage: "camera",
          code: "CAMERA_DISCOVERY_IPC_FAILED",
          retryable: true
        }
      });
    }
  }

  async function startSensing() {
    if (!cameraConsent) {
      setSnapshot((current) => ({
        ...current,
        message: "Confirm temporary camera consent before starting sensing."
      }));
      return;
    }
    if (!selectedCameraId) {
      setSnapshot((current) => ({
        ...current,
        message: "Select an available camera before starting sensing."
      }));
      return;
    }

    setBusy(true);
    try {
      const result = await window.pulseQuest.startMeasurement(selectedCameraId);
      setSnapshot(await window.pulseQuest.getSnapshot());
      if (!result.ok) {
        setSnapshot((current) => ({ ...current, message: result.message }));
        return;
      }
      setMission((current) => startMission(current));
    } catch {
      setSnapshot((current) => ({
        ...current,
        status: "error",
        reading: null,
        message: "Could not start sensing. Review the sensor status or continue manually."
      }));
    } finally {
      setBusy(false);
    }
  }

  async function stopSensing() {
    setBusy(true);
    setManualHeld(false);
    try {
      const result = await window.pulseQuest.stopMeasurement();
      setSnapshot(await window.pulseQuest.getSnapshot());
      if (!result.ok) {
        setSnapshot((current) => ({ ...current, message: result.message }));
      }
    } catch {
      setSnapshot((current) => ({
        ...current,
        status: "error",
        reading: null,
        message: "Could not confirm camera shutdown. Restart PulseQuest before trying again."
      }));
    } finally {
      setBusy(false);
    }
  }

  function beginManualMission() {
    setMission((current) => startMission(current));
  }

  function replay() {
    setManualHeld(false);
    setMission(replayMission());
  }

  const signalStatus = gameSignal.available
    ? "Signal ready"
    : isMeasuring
      ? "Waiting for a fresh signal"
      : "Sensor optional";

  return (
    <main className="game-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="PulseQuest home">
          <span className="brand-mark"><Activity size={18} aria-hidden="true" /></span>
          <span>pulsequest</span>
        </a>
        <div className="topbar-actions">
          <span className={`signal-pill ${gameSignal.available ? "signal-pill-ready" : ""}`} role="status">
            <Signal size={14} aria-hidden="true" />
            {signalStatus}
          </span>
          <button
            className="sensor-toggle"
            type="button"
            aria-expanded={sensorSetupOpen}
            aria-controls="sensor-setup"
            onClick={() => setSensorSetupOpen((open) => !open)}
          >
            <Camera size={15} aria-hidden="true" />
            {sensorSetupOpen ? "Close sensor setup" : "Connect sensor"}
          </button>
        </div>
      </header>

      <section className="mission-heading" aria-labelledby="page-title">
        <div className="heading-copy">
          <div className="eyebrow"><span className="eyebrow-dot" /> YOUR FIRST QUEST</div>
          <h1 id="page-title">Awaken the <em>Core.</em></h1>
          <p>Bring a quiet sanctuary back to life, one moment of energy at a time.</p>
        </div>
        <div className="mission-duration">
          <Compass size={17} aria-hidden="true" />
          <span>ABOUT 90 SECONDS OF ACTIVE CHARGING</span>
        </div>
      </section>

      <section className="mission-layout" aria-label="Awaken the Core mission">
        <div className="sanctuary">
          <div className="sanctuary-label">
            <span className={`sanctuary-indicator ${chargeInputActive ? "is-charging" : ""}`} />
            {chargeInputActive ? `CORE ${missionStage.label.toUpperCase()}` : "THE SANCTUARY"}
          </div>
          <Suspense
            fallback={
              <div className="core-canvas" role="status">
                <div className="canvas-fallback">Preparing the sanctuary…</div>
              </div>
            }
          >
            <LivingCoreScene
              mission={mission}
              chargeInputActive={chargeInputActive}
              reducedMotion={reducedMotion}
              onMissionChange={setMission}
            />
          </Suspense>
          <div className="scene-caption" aria-hidden="true">
            {mission.phase === "complete"
              ? "The sanctuary has returned to full light."
              : chargeInputActive
                ? `The core is ${missionStage.label.toLowerCase()} with your steady input.`
                : "A little energy will wake the light."}
          </div>
        </div>

        <aside className="mission-card" aria-labelledby="mission-title">
          <div className="card-kicker"><span>MISSION 01</span><span className="card-kicker-mark" aria-hidden="true">✳</span></div>
          <div className="mission-emblem"><Compass size={21} strokeWidth={1.6} aria-hidden="true" /></div>
          <h2 id="mission-title">Awaken the Core</h2>
          <p className="mission-description">
            Let a fresh sensor signal or your own steady hold restore the core. Both ways charge at the same pace.
          </p>

          <div className="progress-heading">
            <span>CORE ENERGY</span>
            <strong>{Math.round(mission.energy * 100)}%</strong>
          </div>
          <div className="awakening-stages" aria-label={`Core stage: ${missionStage.label}`}>
            {MISSION_STAGES.map((stage) => {
              const reached = mission.energy >= stage.threshold;
              return (
                <div
                  className={`awakening-stage ${reached ? "awakening-stage-reached" : ""} ${missionStage.id === stage.id ? "awakening-stage-current" : ""}`}
                  key={stage.id}
                  aria-current={missionStage.id === stage.id ? "step" : undefined}
                >
                  <span>{stage.shortLabel}</span>
                  <small>{stage.label}</small>
                </div>
              );
            })}
          </div>
          <div
            className="progress-track"
            role="progressbar"
            aria-label="Core energy"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(mission.energy * 100)}
          >
            <div className="progress-fill" style={{ width: `${mission.energy * 100}%` }} />
          </div>

          <p className="mission-status" role="status" aria-live="polite">
            {mission.phase === "ready" && "Choose how you want to begin. Sensor setup is optional."}
            {mission.phase === "playing" && gameSignal.available && !manualHeld && "Fresh signal detected. Progress is building."}
            {mission.phase === "playing" && !gameSignal.available && !manualHeld && "Progress is safe. Hold the control below to keep charging manually."}
            {mission.phase === "playing" && manualHeld && "Manual charge active. Keep holding to build energy."}
            {mission.phase === "complete" && "The sanctuary is awake. Your progress is complete."}
          </p>
          <div
            className={`input-mode ${chargeInputActive ? "input-mode-active" : ""}`}
            aria-label={`Input status: ${inputMode}`}
          >
            <span aria-hidden="true" />
            {inputMode}
          </div>

          {mission.phase === "ready" && (
            <button className="primary-action" type="button" onClick={beginManualMission}>
              <Play size={16} fill="currentColor" aria-hidden="true" />
              Begin with manual play
            </button>
          )}

          {mission.phase === "playing" && (
            <button
              id="charge-control"
              className={`charge-action ${manualHeld ? "charge-action-active" : ""}`}
              type="button"
              aria-pressed={manualHeld}
              aria-describedby="charge-instructions"
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                setManualHeld(true);
              }}
              onPointerUp={() => setManualHeld(false)}
              onPointerCancel={() => setManualHeld(false)}
              onLostPointerCapture={() => setManualHeld(false)}
              onKeyDown={(event) => {
                if (event.code === "Space") {
                  event.preventDefault();
                  setManualHeld(true);
                }
              }}
              onKeyUp={(event) => {
                if (event.code === "Space") {
                  event.preventDefault();
                  setManualHeld(false);
                }
              }}
              onBlur={() => setManualHeld(false)}
            >
              <span className="charge-orb" aria-hidden="true" />
              {manualHeld ? "Charging manually" : "Hold to charge"}
            </button>
          )}

          {mission.phase === "complete" && (
            <button className="primary-action" type="button" onClick={replay}>
              <RotateCcw size={16} aria-hidden="true" />
              Replay mission
            </button>
          )}
          {mission.phase === "playing" && (
            <p className="charge-instructions" id="charge-instructions">
              Press and hold, or hold <kbd>Space</kbd> anywhere outside a form field. Releasing pauses manual charging.
            </p>
          )}
          <div className="mission-footnote">
            <ShieldCheck size={14} aria-hidden="true" />
            <span>No BPM, confidence, or health score changes your progress.</span>
          </div>
        </aside>
      </section>

      {sensorSetupOpen && (
        <section className="sensor-panel" id="sensor-setup" aria-labelledby="sensor-title">
          <div className="sensor-panel-heading">
            <div>
              <div className="section-kicker">OPTIONAL INPUT</div>
              <h2 id="sensor-title">Connect a camera sensor</h2>
            </div>
            <span
              className={`status-chip status-${snapshot.status === "error" ? "error" : snapshot.status === "idle" || snapshot.status === "not-configured" ? "neutral" : snapshot.status === "measuring" ? "positive" : "working"}`}
              role="status"
            >
              <span aria-hidden="true" />
              {getSensorStageLabel(snapshot.status, cameraDiscovery, gameSignal.available)}
            </span>
          </div>

          <p className="sensor-intro">
            Camera access is optional. PulseQuest uses only a validated signal-availability state for charging;
            raw video is not saved or recorded.
          </p>

          <div className="sensor-notice" role="status" aria-live="polite">
            <ShieldCheck size={17} aria-hidden="true" />
            <span>{snapshot.message}</span>
          </div>
          {snapshot.diagnostic && (
            <p className="diagnostic-line">
              Diagnostic: <code>{snapshot.diagnostic.stage}/{snapshot.diagnostic.code}</code>
              {snapshot.diagnostic.retryable ? " — retry may be possible." : ""}
            </p>
          )}

          {cameraConsent && cameraDiscovery && !cameraDiscovery.ok && (
            <div className="camera-notice" role="alert">
              <span>
                <strong>{cameraDiscovery.reason === "no-cameras" ? "No camera found. " : "Camera discovery failed. "}</strong>
                {cameraDiscovery.message}
                <small>
                  Diagnostic: <code>{cameraDiscovery.diagnostic.stage}/{cameraDiscovery.diagnostic.code}</code>
                </small>
              </span>
              <button type="button" className="text-button" onClick={refreshCameras} disabled={busy}>
                Retry discovery
              </button>
            </div>
          )}

          {cameraConsent && cameras.length === 1 && (
            <div className="camera-select-row"><span>CAMERA SOURCE</span><strong>{cameras[0].label}</strong></div>
          )}
          {cameraConsent && cameras.length > 1 && (
            <label className="camera-select-row">
              <span>CAMERA SOURCE</span>
              <select
                value={selectedCameraId}
                onChange={(event) => setSelectedCameraId(event.target.value)}
                disabled={busy || isMeasuring || isTransitioning}
              >
                {cameras.map((camera) => (
                  <option key={camera.id} value={camera.id}>{camera.label}</option>
                ))}
              </select>
            </label>
          )}

          <label className="consent-row">
            <input
              type="checkbox"
              checked={cameraConsent}
              onChange={(event) => {
                const consented = event.target.checked;
                setCameraConsent(consented);
                if (consented) {
                  void refreshCameras();
                } else {
                  setCameraDiscovery(null);
                  setSelectedCameraId("");
                }
              }}
              disabled={busy || isMeasuring || isTransitioning}
            />
            <span>
              I allow temporary webcam access for live pulse sensing. Video acquisition begins only when I choose
              Start sensing and is released on Stop or session failure.
            </span>
          </label>

          <div className="sensor-actions">
            <button
              className="primary-action sensor-start"
              type="button"
              onClick={startSensing}
              disabled={busy || isMeasuring || isTransitioning || !cameraConsent || !selectedCameraId}
            >
              <Play size={15} fill="currentColor" aria-hidden="true" />
              Start sensing
            </button>
            <button
              className="secondary-action"
              type="button"
              onClick={stopSensing}
              disabled={busy || snapshot.status === "stopping" || (!isMeasuring && snapshot.status !== "error")}
            >
              <Square size={14} aria-hidden="true" />
              Stop sensor
            </button>
          </div>

          <p className="sensor-footnote">
            <Camera size={14} aria-hidden="true" />
            {cameraConsent && cameraDiscovery?.ok
              ? "Camera access stays off until you start sensing."
              : "Confirm consent to discover available cameras."}
          </p>
        </section>
      )}

      <section className="help-strip" aria-label="Mission guidance">
        <div className="help-strip-icon"><CircleHelp size={17} aria-hidden="true" /></div>
        <div>
          <strong>Signal unavailable?</strong>
          <p>Keep your progress and continue by holding the manual control. Sensor readiness and camera access never block the mission.</p>
        </div>
        <div className="help-strip-check"><Check size={15} aria-hidden="true" /> Progress retained</div>
      </section>

      <footer className="game-footer">
        <span>PULSEQUEST · AWAKEN THE CORE</span>
        <span>PLAY AT YOUR OWN PACE</span>
      </footer>
    </main>
  );
}
