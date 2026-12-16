# PulseQuest engineering remediation design

## Understanding

- PulseQuest is focused on M0 sensor feasibility; physical Windows pulse acquisition has not been verified.
- The target repository is `gsimeon/pulsequest` on `main`. The Desktop folder is not a Git checkout.
- The installed and declared SmartSpectra SDK is already `3.6.0-rc.3`; the stale M0 checklist still mentions `3.5.0`.
- The adapter must keep API-key access in Electron main, request explicit camera consent, and fail closed unless readiness is `ready`.
- The product must not invent readings or infer health, emotion, or personal worth from pulse.
- The remediation includes diagnostics, lifecycle tests, a signal contract, accessibility/responsiveness, CI, and a dependency audit.
- Real hardware validation remains a manual milestone; CI must not claim to verify a physical camera.

## Assumptions and non-goals

- Preserve the current RC3 integration and camera-consent flow unless compatibility evidence proves a change is needed.
- Breathing and cardio bundles are required for readiness; only validated pulse is exposed to the game-facing signal contract.
- Do not build the 3D mission or add a pulse-to-game intensity mapping in this work.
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

## Non-functional requirements

- **Performance:** O(1) local signal-state updates per event; no additional service or heavy processing.
- **Privacy/security:** no renderer API key, raw camera frames, persistent sensor payloads, or breathing outputs; redact credentials from diagnostics.
- **Reliability:** fail closed before acquisition when readiness is blocked/inconclusive; clear stale or invalid game signal.
- **Maintenance:** typed contracts, pure signal-processor tests, CI checks, and synchronized M0 documentation.
- **Scale:** single-user local desktop application; no backend, accounts, or server-side signal processing.
