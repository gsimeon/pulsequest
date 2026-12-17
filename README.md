# PulseQuest — M1/M2 First Playable Mission

**Tagline:** Awaken the Core.

PulseQuest is a local-first Electron + React + Vite + TypeScript game prototype. Its first mission pairs a procedural React Three Fiber scene with an optional SmartSpectra sensor input and an equivalent manual control.

## Current state — read this first

### Implemented in code
- Electron desktop shell with context isolation, sandboxing, and no renderer Node access (`electron/main/index.ts`).
- Narrow typed preload/IPC boundary (`electron/preload/index.ts`, `electron/shared/contracts.ts`) with live sensing-status and game-signal updates. The main process publishes changed signal states and marks readings unavailable when they become stale.
- Main-process `SmartSpectraAdapter` (`electron/main/SmartSpectraAdapter.ts`) wired against `@smartspectra/node-sdk@3.6.0-rc.3` and `@smartspectra/node-sdk/messages`:
  - Reads `PRESAGE_API_KEY` only in the Electron main process, from the process environment or an ignored local `.env` file.
  - Requests breathing and cardio bundles for RC3 device readiness; only validated pulse is exposed to gameplay.
  - Runs the RC3 device-readiness preflight and does not start measurement unless its verdict is `ready`.
  - Bounds readiness at 15 seconds and cleanup operations at 3 seconds so pending SDK calls cannot block Stop or shutdown indefinitely.
  - Reports phase-aware, credential-redacted diagnostics to the Electron main-process log and safe recovery guidance to the UI.
  - Reports per-metric status, including actionable no-face guidance.
  - Sets `enableTelemetry: false`.
  - Discovers Windows cameras via `SmartSpectraSDK.availableCameras()` and selects by ID via `CameraSelection.byId(...)` (supporting explicit selection in the UI when multiple cameras are present).
  - Decodes `cardio.pulseRate` via `decodeMetrics`, requiring explicit stability metadata (`stable === true`), rejecting confidence `< 40%`, malformed/missing payloads, and readings outside the documented `40–110 BPM` operating range without fabricating BPM. Empty metrics events also clear any previously displayed reading.
  - Releases SDK resources via `stopAsync()` and `destroy()` on stop and app `before-quit`.
- A pure game-signal contract (`electron/main/SignalProcessor.ts`) that expires validated pulse after 12 seconds and keeps `normalizedIntensity` null.
- A playable “Awaken the Core” mission with a procedural 3D sanctuary, bounded progress, completion, replay, and responsive DOM controls outside the canvas.
- Fresh signal availability or a held Space/on-screen control charge at the same fixed rate. Sensor loss pauses signal charging without losing progress. BPM and confidence never affect gameplay.
- Optional camera setup with explicit consent before discovery/acquisition, diagnostics, responsive layout, keyboard focus, reduced-motion support, and accessible status/progress.
- Focused mission and sensing tests, plus GitHub Actions CI for typecheck, unit tests, and production build (`.github/workflows/ci.yml`).

### Verification
- TypeScript typecheck, all 32 unit tests, and the production build pass locally.
- These checks use mocks and do not establish that physical pulse capture works.

### Not yet verified on physical hardware
- **Real webcam acquisition and live pulse capture on Windows 10 Pro 22H2 have not yet been recorded.** Device readiness requires network access to SmartSpectra; a blocked or inconclusive verdict prevents acquisition. Do not mark M0 complete until a physical camera test produces a real pulse measurement and the test evidence is documented.
- The readiness timeout bounds how long PulseQuest waits, but the SDK does not expose a cancellation API through the current adapter contract. A readiness operation that times out may still be pending internally while cleanup is attempted; physical camera release after that case must be verified before M0 is considered complete.
- Hardware signal handoff to the mission remains unverified. Manual play is available without the sensor.
- The latest `npm audit` (2026-12-17) reports 8 advisories: 3 moderate, 2 high, and 3 critical across Electron/Vite/Vitest-related dependencies. Available automatic fixes require major Electron and Vitest upgrades; do not use `npm audit fix --force` without a separate compatibility review.

## Requirements

- Windows 10/11 x64
- Node.js 24 LTS recommended (Node.js 20+ minimum per current SDK docs)
- npm
- Git
- Antigravity IDE
- Presage SmartSpectra API key

The supported OS target is Windows 10/11 x64. The development environment previously recorded as Windows 11 x64 and the physical validation target, Windows 10 Pro 22H2, are distinct; neither is considered hardware-validated until its webcam test evidence is recorded.

## Setup in PowerShell

The GitHub Actions workflow runs the same typecheck, unit tests, and build on Windows. It does not verify physical camera acquisition.

```powershell
node -v
npm -v
git --version

# From the project directory
npm install
```

Set the API key in the current PowerShell session (or your Windows user environment):

```powershell
$env:PRESAGE_API_KEY = "YOUR_ACTUAL_API_KEY"
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
npm run dev
```

For local development, the main process also reads `PRESAGE_API_KEY` from a `.env` file in the project directory when the environment variable is unset. The file is git-ignored; never commit or paste a real key into source files or `VITE_*` variables.

*(Clearing `ELECTRON_RUN_AS_NODE` is required if launching from a terminal inside an Electron-based IDE that inherits `ELECTRON_RUN_AS_NODE=1`.)*

## Try the mission

1. Start PulseQuest with `npm run dev`.
2. Choose **Begin with manual play**.
3. Hold the on-screen control or hold **Space** to charge. Release to pause.
4. Sensor setup is optional under **Connect sensor**. Camera access starts only after explicit consent and **Start sensing**.
5. Replay is available after the Core reaches 100% energy.

Progress advances only during active charging, at a fixed capped rate. A long frame or returning from a backgrounded window cannot instantly complete the mission.

## Verification commands

```powershell
npm install
npm run typecheck
npm test
npm run build
```

Metrics guide:
https://presagetech.com/docs/smartspectra-sdk/nodejs/metrics

Telemetry and privacy:
https://presagetech.com/docs/smartspectra-sdk/telemetry-and-privacy

## Product and privacy constraints

- The pulse metric is a gradual game input, not a medical reading or a score of health, emotion, or personal worth.
- The 40–110 BPM range and 40% confidence minimum are technical acceptance filters, not medical boundaries. Confirm them against the exact SmartSpectra release documentation and real hardware behavior before treating them as final product limits.
- Do not label a high or low pulse as good/bad.
- The documented pulse result reflects a multi-second (~12-second) averaged window; do not design instant heartbeat-reactive mechanics.
- Ask for explicit camera consent before acquisition.
- Explain that RC3 requests breathing and cardio bundles for device readiness; only validated pulse is exposed to gameplay.
- Do not record or save raw camera video.
- Keep the API key in the Electron main process environment; never expose it to React or `VITE_*` variables.
- Disable SDK telemetry (`enableTelemetry: false`), and note that server-authenticated SDK requests still require network communication with Presage authentication/processing services.
- Game remains usable without sensing; invalid confidence, unstable readings, or out-of-range BPM must not produce fabricated game input.

## Known M0 limitations

- Physical webcam acquisition, real-world latency/confidence behavior, and hardware stop/shutdown have not yet been verified on the target Windows machine.
- Hardware sensor-to-game behavior has not been physically verified; continue to use manual play when sensor readiness is unavailable.
- No backend, database, accounts, multiplayer, leaderboard, AI, or medical interpretation.

## Definition of done for M0

- SDK readiness passes on the target Windows 10 Pro 22H2 machine with the API key supplied through environment variables or a local ignored `.env`.
- Camera is discovered and selected using a verified camera ID.
- A physical test produces a decoded pulse measurement and confidence value from SDK output.
- UI displays only actual validated SDK data.
- Stop and shutdown release the camera/SDK resources.
- Missing key, no camera, low confidence, out-of-range BPM, invalid payload, and SDK errors are handled without fake data.
- The game signal becomes unavailable after 12 seconds without a fresh validated sample and never emits a fabricated intensity.
- A concise test report documents versions, commands, evidence, and unresolved issues.

## First mission acceptance

- Mission progress is capped from 0–100% and charges only from fresh signal availability or held manual input.
- Signal loss retains progress and stops sensor-driven charging; manual play remains available.
- The objective, progress, status, and controls remain available outside the 3D canvas and with reduced motion enabled.
- Completion and replay work without sensor access. BPM, confidence, and medical meaning do not influence the outcome.
