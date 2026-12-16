# PulseQuest engineering remediation design

## Understanding

- PulseQuest is progressing from M0 sensor feasibility into M1/M2 game work while physical Windows pulse acquisition remains unverified.
- The target repository is `gsimeon/pulsequest` on `main`. The Desktop folder is not a Git checkout.
- The installed and declared SmartSpectra SDK is already `3.6.0-rc.3`; the stale M0 checklist still mentions `3.5.0`.
- The adapter must keep API-key access in Electron main, request explicit camera consent, and fail closed unless readiness is `ready`.
- The product must not invent readings or infer health, emotion, or personal worth from pulse.
- The remediation includes diagnostics, lifecycle tests, a signal contract, accessibility/responsiveness, CI, a dependency audit, and one playable mission.
- Real hardware validation remains a manual milestone; CI must not claim to verify a physical camera.

## Assumptions and non-goals

- Preserve the current RC3 integration and camera-consent flow unless compatibility evidence proves a change is needed.
- Breathing and cardio bundles are required for readiness; only validated pulse is exposed to the game-facing signal contract.
- Build only the first mission, Awaken the Core; defer other missions, packaging, signing, backend, accounts, and multiplayer.
- Mission charging uses fresh signal availability at a fixed bounded rate or an equivalent manual control. BPM and confidence do not affect reward rate; `normalizedIntensity` remains null.
- A keyboard/mouse fallback must make the mission completable without sensing and must never fabricate a sensor reading.
- Do not force major dependency upgrades. Any such upgrade needs separate compatibility review and approval.
- Do not store camera frames, raw sensor payloads, or breathing measurements.
- The signal processor is local, pure, lightweight, and non-persistent; the only external service dependency remains SmartSpectra.

## Decision log

| Decision | Alternatives considered | Rationale |
| --- | --- | --- |
| Keep SmartSpectra `3.6.0-rc.3` and correct stale documentation. | Downgrade to `3.5.0`; upgrade without compatibility evidence. | Local installed and declared versions already agree on RC3, and previous Windows behavior required the newer readiness flow. |
| Keep readiness fail-closed and use breathing/cardio bundles only to qualify readiness. | Start after an inconclusive check; treat breathing as a gameplay feature. | Avoids the previously observed setup risk and limits gameplay data to validated pulse. |
| Add phase-aware, redacted main-process diagnostics. | Show raw SDK exceptions to the renderer; log credentials or payloads. | Gives developers actionable failure context without exposing secrets or sensitive sensing data. |
| Add a sensor-contract-first signal processor; keep `normalizedIntensity` null. | Map absolute BPM; add per-session baseline calibration. | Avoids inventing physiological meaning before product mapping is approved. |
| Expire signal availability after 12 seconds without a fresh validated sample; explicit SDK loss clears immediately. | Keep the last value indefinitely; choose a longer timeout. | User-selected freshness boundary; stale values must not continue influencing gameplay. |
| Add CI for typecheck, unit/integration tests, and build; keep hardware testing manual. | Treat mocked tests as hardware proof. | CI cannot verify the user's physical camera or service access. |
| Audit dependencies before updating; apply only clearly compatible fixes. | Run forced major upgrades. | Reduces advisory risk while protecting Electron/native SDK compatibility. |
| Represent camera discovery as a typed result that distinguishes no camera from discovery failure. | Return an empty array for both cases; rely on thrown IPC errors. | Preserves actionable recovery guidance across the Electron boundary without relying on exception serialization. |
| Begin the game foundation and one mission while the physical M0 test remains pending. | Block all game work until hardware verification; build multiple missions immediately. | Enables parallel progress without claiming sensor readiness or overextending scope. |
| Use React Three Fiber and Drei for the renderer scene. | Imperative Three.js scene; defer 3D for a 2.5D mission. | Fits the existing React renderer and supports a maintainable single mission. |
| Charge the Core at a fixed bounded rate while a fresh validated signal is available; give manual controls the same rate. | Reward higher BPM or confidence; derive energy directly from absolute pulse. | Keeps gameplay independent of physiological intensity and camera-quality scoring. |
| Pause charge on signal loss, retain progress, and allow manual completion. | Drain progress or pause the whole mission. | Avoids penalizing sensing failure and preserves accessibility. |
| Make the mission game-first, with explicit opt-in to sensing and secondary diagnostics. | Keep the technical sensing dashboard as the primary experience. | Makes the game the product while retaining consent and troubleshooting access. |
| Use a calm luminous sanctuary and a warm, procedural Living Energy Core as the visual anchor. | Copy external reference art or use a generic dark dashboard aesthetic. | Preserves the existing palette and creates a distinct, asset-independent game identity. |

## Design

### Sensing diagnostics and lifecycle

Keep the adapter in Electron main. Add a typed diagnostic model for configuration, camera discovery/selection, readiness, acquisition, and shutdown. Record a stable SDK error code, retryability, SDK version, whether camera initialization succeeded, and a credential-redacted diagnostic message in the main-process developer log. Never send raw SDK exceptions, keys, or payloads to the renderer. The renderer receives only actionable, user-safe status text and structured non-secret status fields.

Every failed start/readiness path must release SDK resources. Session-generation checks must prevent late callbacks from an old session mutating the current snapshot. Update focused tests for constructor/readiness/acquisition failures, cleanup, retryability/status propagation, credential redaction, and callbacks after teardown.

### Signal contract

Add a pure `SignalProcessor` that accepts validated `PulseReading` samples plus explicit unavailable/loss notifications from the adapter. It emits:

```ts
interface GameSignal {
  available: boolean;
  normalizedIntensity: null;
  confidence: number | null;
  timestamp: number | null;
}
```

A fresh validated sample marks the signal available. Explicit SDK loss, `needs-action`, failed validation, stop, or readiness failure clears availability immediately. If no fresh valid sample arrives for 12 seconds, mark it unavailable and clear confidence/timestamp. Do not retain a stale value or expose raw BPM through this contract. Add unit tests for fresh, expired, explicit-loss, reset, and repeated-session states.

### Documentation and user experience

Update the M0 checklist and README to RC3, readiness behavior, the purpose of requested metrics, the limits of automated tests, and the still-unverified hardware milestone. Explain in camera-consent/setup copy that breathing/cardio bundles support readiness while gameplay receives only validated pulse. Improve narrow-window layout, typography/contrast, keyboard focus, and accessible status announcements. Do not add a camera preview in this pass.

### CI and dependency maintenance

Add GitHub Actions for dependency installation, typecheck, unit/integration tests, and production build. Run a fresh `npm audit`, identify direct/transitive advisories, and update only compatible dependencies with focused checks. Leave breaking major upgrades for separate approval. CI must label hardware verification as manual and outstanding.

### Camera discovery and readiness feedback

Return camera discovery as a typed result that distinguishes an empty device list from an SDK or permission failure. Keep the result safe for renderer IPC, expose a stable diagnostic code and actionable retry guidance, and never forward raw SDK exception text. Show camera connection and readiness checks as separate progress states. Explain that SDK confidence is technical signal quality, not a health or fitness score.

### M1/M2 game foundation and first mission

Use React Three Fiber and Drei within the existing renderer. Keep mission progression in a small pure state module and high-frequency visuals in the R3F frame loop/refs. Build a game-first Awaken the Core flow with a procedural luminous sanctuary, one clear objective, no countdown/failure state, and replay after completion.

The mission charges at a fixed capped rate while the main-process game-signal contract reports a fresh validated reading. Do not derive charge from BPM or confidence; keep `normalizedIntensity` null. Publish signal availability/loss and the 12-second stale transition through typed IPC updates. On loss, pause sensor charge, retain earned progress, and return the Core to a calm visual state. Holding Space or an equivalent visible mouse control charges at the same rate without creating or displaying a synthetic pulse reading. Target about 90 seconds of active charging. Respect reduced-motion preferences and keep all objectives, status, progress, and controls available outside the canvas.

### Implementation status

- The first playable mission and the R3F/Drei procedural sanctuary are implemented in the renderer.
- The mission uses a pure state module with a 90-second active-charge target and a 100 ms maximum frame contribution. Manual input and fresh signal availability use the same rate; losing a fresh signal retains progress.
- The main process pushes changed game-signal states through the typed preload bridge and checks once per second for the 12-second stale transition. The renderer does not poll per frame for sensor data.
- Typecheck, 32 unit tests, and the production build pass locally. Physical webcam acquisition and signal handoff remain unverified and are still a separate manual milestone.

## Non-functional requirements

- **Performance:** O(1) local signal-state updates per event; no additional service or heavy processing.
- **Privacy/security:** no renderer API key, raw camera frames, persistent sensor payloads, or breathing outputs; redact credentials from diagnostics.
- **Reliability:** fail closed before acquisition when readiness is blocked/inconclusive; clear stale or invalid game signal.
- **Maintenance:** typed contracts, pure signal-processor tests, CI checks, and synchronized M0 documentation.
- **Scale:** single-user local desktop application; no backend, accounts, or server-side signal processing.
