import { useEffect, useState } from "react";
import { Activity, Camera, CircleHelp, Compass, HeartPulse, Play, ShieldCheck, Square } from "lucide-react";
import type { CameraDiscoveryResult, CameraOption, SensingSnapshot } from "../electron/shared/contracts";

const initial: SensingSnapshot = {
  status: "not-configured",
  cameraLabel: null,
  reading: null,
  message: "The sensing adapter is awaiting verified SmartSpectra integration.",
  diagnostic: null
};

export default function App() {
  const [snapshot, setSnapshot] = useState<SensingSnapshot>(initial);
  const [cameraDiscovery, setCameraDiscovery] = useState<CameraDiscoveryResult | null>(null);
  const [selectedCameraId, setSelectedCameraId] = useState<string>("");
  const [busy, setBusy] = useState(false);
  const [cameraConsent, setCameraConsent] = useState(false);
  const cameras = cameraDiscovery?.ok ? cameraDiscovery.cameras : [];

  async function refreshCameras() {
    try {
      const result = await window.pulseQuest.listCameras();
      setCameraDiscovery(result);
      if (!result.ok) {
        setSelectedCameraId("");
        return;
      }

      setSelectedCameraId(current => {
        if (current && result.cameras.some(cam => cam.id === current)) return current;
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

  useEffect(() => {
    window.pulseQuest.getSnapshot().then(setSnapshot).catch(() => {
      setSnapshot({ ...initial, status: "error", message: "Could not read sensing status from the desktop process." });
    });
    return window.pulseQuest.onSnapshot(setSnapshot);
  }, []);

  async function start() {
    if (!cameraConsent) {
      setSnapshot(current => ({
        ...current,
        message: "Please confirm temporary camera consent before starting sensing."
      }));
      return;
    }

    setBusy(true);
    try {
      const result = await window.pulseQuest.startMeasurement(selectedCameraId || undefined);
      setSnapshot(await window.pulseQuest.getSnapshot());
      if (!result.ok) setSnapshot(current => ({ ...current, message: result.message }));
    } catch {
      setSnapshot(current => ({
        ...current,
        status: "error",
        reading: null,
        message: "Could not start sensing. Review the desktop diagnostics and try again."
      }));
    } finally {
      setBusy(false);
    }
  }

  async function stop() {
    setBusy(true);
    try {
      const result = await window.pulseQuest.stopMeasurement();
      setSnapshot(await window.pulseQuest.getSnapshot());
      if (!result.ok) {
        setSnapshot(current => ({ ...current, message: result.message }));
      }
    } catch {
      setSnapshot(current => ({
        ...current,
        status: "error",
        reading: null,
        message: "Could not confirm camera shutdown. Restart PulseQuest before trying again."
      }));
    } finally {
      setBusy(false);
    }
  }

  const isTransitioning =
    snapshot.status === "discovering-camera" ||
    snapshot.status === "checking-readiness" ||
    snapshot.status === "stopping";
  const isActive =
    snapshot.status === "measuring" ||
    snapshot.status === "discovering-camera" ||
    snapshot.status === "checking-readiness";

  const statusLabel =
    snapshot.status === "measuring" ? "Measuring" :
    snapshot.status === "discovering-camera" ? "Connecting camera" :
    snapshot.status === "checking-readiness" ? "Checking readiness" :
    snapshot.status === "stopping" ? "Stopping" :
    snapshot.status === "error" ? "Needs attention" :
    snapshot.status === "idle" ? "Ready" : "Setup pending";

  return (
    <main className="shell">
      <header className="topbar">
        <a className="brand" href="#"><span className="brand-mark"><Activity size={19} /></span><span>pulsequest</span></a>
        <div className="top-meta"><span className="desktop-pill">DESKTOP EDITION</span><span className="avatar">PQ</span></div>
      </header>

      <section className="hero">
        <div className="eyebrow"><span className="eyebrow-dot" /> MISSION CONTROL <span className="eyebrow-line" /></div>
        <h1>Your heartbeat.<br /><em>Your mission.</em> Your world.</h1>
        <p className="intro">A new kind of adventure, shaped by your live signal. First, let’s make sure your sensing setup is ready.</p>
      </section>

      <section className="workspace">
        <div className="panel sensing-panel" aria-labelledby="sensing-title">
          <div className="panel-heading">
            <div><div className="section-kicker">01 / SENSING LINK</div><h2 id="sensing-title">Connect your signal</h2></div>
            <span className={`status-chip ${snapshot.status === "error" ? "status-error" : ""}`} role="status" aria-live="polite"><span aria-hidden="true" />{statusLabel}</span>
          </div>
          <div className="signal-display">
            <div className="pulse-orbit"><div className="pulse-core"><HeartPulse size={34} strokeWidth={1.6} /></div><span className="orbit orbit-one" /><span className="orbit orbit-two" /></div>
            <div className="reading"><div className="reading-value">{snapshot.reading ? snapshot.reading.bpm : "—"} <small>BPM</small></div><div className="reading-caption">LIVE PULSE RATE</div></div>
          </div>
          <div className="metric-row">
            <div className="metric"><span>CAMERA</span><strong>{snapshot.cameraLabel ?? "Not selected"}</strong></div>
            <div className="metric"><span>CONFIDENCE</span><strong>{snapshot.reading?.confidence != null ? `${Math.round(snapshot.reading.confidence * 100)}%` : "—"}</strong></div>
            <div className="metric"><span>VALIDATION</span><strong>{snapshot.reading ? "Reading received" : "Awaiting signal"}</strong></div>
          </div>
          <p className="confidence-explainer">Confidence reflects technical signal quality, not health or fitness.</p>
          <div className="notice" role="status" aria-live="polite" aria-atomic="true"><ShieldCheck size={17} aria-hidden="true" /><span>{snapshot.message}</span></div>
          {snapshot.diagnostic && (
            <p className="diagnostic-line">
              Diagnostic: <code>{snapshot.diagnostic.stage}/{snapshot.diagnostic.code}</code>
              {snapshot.diagnostic.retryable ? " — retry may be possible." : ""}
            </p>
          )}
          {cameraConsent && cameraDiscovery && !cameraDiscovery.ok && (
            <div className="notice camera-notice" role="alert" aria-atomic="true">
              <span>
                <strong>{cameraDiscovery.reason === "no-cameras" ? "No camera found. " : "Camera discovery failed. "}</strong>
                {cameraDiscovery.message}
                <small>Diagnostic: <code>{cameraDiscovery.diagnostic.stage}/{cameraDiscovery.diagnostic.code}</code></small>
              </span>
              <button className="camera-retry" type="button" onClick={refreshCameras} disabled={busy}>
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
                disabled={busy || isActive || isTransitioning}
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
              disabled={busy || isActive}
            />
            <span>
              I allow temporary webcam access for live pulse sensing. Breathing and cardio metrics support device readiness;
              only validated pulse is exposed to gameplay. Raw video is not saved or recorded.
            </span>
          </label>
          <div className="actions">
            <button className="primary-button" onClick={start} disabled={busy || isActive || isTransitioning}><Play size={16} fill="currentColor" /> Start sensing</button>
            <button className="secondary-button" onClick={stop} disabled={busy || snapshot.status === "stopping" || (!isActive && snapshot.status !== "error")}><Square size={15} /> Stop</button>
          </div>
          <p className="fine-print"><Camera size={13} aria-hidden="true" /> After consent, PulseQuest lists available cameras. Video acquisition starts only when you choose Start sensing and is released on Stop or session failure.</p>
        </div>

        <aside className="side-column">
          <div className="panel mission-panel">
            <div className="section-kicker">02 / YOUR FIRST QUEST</div>
            <div className="mission-icon"><Compass size={24} /></div>
            <h3>Awaken the Core</h3>
            <p>Bring the world’s dormant energy core to life. Your signal will become one of the inputs that shapes its energy.</p>
            <div className="mission-footer"><span className="lock-dot" /> <span>MISSION PREVIEW</span><span className="soon">COMING NEXT</span></div>
          </div>
          <div className="help-card"><div className="help-icon"><CircleHelp size={18} /></div><div><strong>Getting a good reading</strong><p>Stay still, keep your camera steady, and use even lighting. Pulse measurements reflect a multi-second (~12 s) window—not instant heartbeat reactions.</p></div></div>
        </aside>
      </section>

      <footer><span>© 2026 PULSEQUEST</span><span>BUILT FOR HUMAN-SENSING PLAY <i>✳</i></span><span>M0 · SENSOR FEASIBILITY</span></footer>
    </main>
  );
}