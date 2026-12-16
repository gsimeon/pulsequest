# PulseQuest — M0

**Tagline:** Your heartbeat. Your mission. Your world.

This is a local-first Electron + React + Vite + TypeScript application for the PulseQuest SmartSpectra SDK Challenge project.

## Current state — read this first

### Implemented in code (verified with TypeScript, build, and mocked unit tests)
- Electron desktop shell with context isolation, sandboxing, and no renderer Node access (`electron/main/index.ts`).
- Narrow typed preload/IPC boundary (`electron/preload/index.ts`, `electron/shared/contracts.ts`) with live `sensing:snapshot` push updates.
- Main-process `SmartSpectraAdapter` (`electron/main/SmartSpectraAdapter.ts`) wired against `@smartspectra/node-sdk@3.6.0-rc.3` and `@smartspectra/node-sdk/messages`:
  - Reads `PRESAGE_API_KEY` only in the Electron main process, from the process environment or an ignored local `.env` file.
  - Requests breathing and cardio bundles for RC3 device readiness; only validated pulse is exposed to gameplay.
  - Runs the RC3 device-readiness preflight and does not start measurement unless its verdict is `ready`.
  - Reports phase-aware, credential-redacted diagnostics to the Electron main-process log and safe recovery guidance to the UI.
  - Reports per-metric status, including actionable no-face guidance.
  - Sets `enableTelemetry: false`.
  - Discovers Windows cameras via `SmartSpectraSDK.availableCameras()` and selects by ID via `CameraSelection.byId(...)` (supporting explicit selection in the UI when multiple cameras are present).
  - Decodes `cardio.pulseRate` via `decodeMetrics`, requiring explicit stability metadata (`stable === true`), rejecting confidence `< 40%`, malformed/missing payloads, and readings outside the documented `40–110 BPM` operating range without fabricating BPM. Empty metrics events also clear any previously displayed reading.
  - Releases SDK resources via `stopAsync()` and `destroy()` on stop and app `before-quit`.
- A pure game-signal contract (`electron/main/SignalProcessor.ts`) that expires validated pulse after 12 seconds and intentionally leaves `normalizedIntensity` null until a mapping is approved.
- React/Vite sensing-status interface (`src/App.tsx`) with explicit webcam consent before camera discovery and acquisition, plus responsive layout, visible keyboard focus, and accessible status announcements.
- Unit tests covering pulse validation, readiness gating, redacted diagnostics, cleanup errors, and signal freshness (`tests/SmartSpectraAdapter.test.ts`, `electron/main/SignalProcessor.test.ts`).
- GitHub Actions CI for typecheck, unit tests, and production build (`.github/workflows/ci.yml`).

### Not yet verified on physical hardware
- **Real webcam acquisition on Windows 11 with a live `PRESAGE_API_KEY` has not yet been recorded.** Device readiness requires network access to SmartSpectra; a blocked or inconclusive verdict prevents acquisition. Do not mark M0 complete until a physical camera test produces a real pulse measurement and the test evidence is documented.
- The game-facing signal contract reports availability and confidence only; `normalizedIntensity` is intentionally null pending an approved product mapping.
- `npm audit` currently reports eight advisories. Available automatic fixes require major Electron and Vitest upgrades; these remain pending a separate compatibility decision.

## Requirements

- Windows 11 x64
- Node.js 24 LTS recommended (Node.js 20+ minimum per current SDK docs)
- npm
- Git
- Antigravity IDE
- Presage SmartSpectra API key

## Setup in PowerShell

```powershell

The GitHub Actions workflow runs the same typecheck, unit tests, and build on Windows. It does not verify physical camera acquisition.powershell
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
- Do not label a high or low pulse as good/bad.
- The documented pulse result reflects a multi-second (~12-second) averaged window; do not design instant heartbeat-reactive mechanics.
- Ask for explicit camera consent before acquisition.
- Explain that RC3 requests breathing and cardio bundles for device readiness; only validated pulse is exposed to gameplay.
- Do not record or save raw camera video.
- Keep the API key in the Electron main process environment; never expose it to React or `VITE_*` variables.
- Disable SDK telemetry (`enableTelemetry: false`), and note that server-authenticated SDK requests still require network communication with Presage authentication/processing services.
- Game remains usable without sensing; invalid confidence, unstable readings, or out-of-range BPM must not produce fabricated game input.

## Known M0 limitations

- Physical webcam acquisition, real-world latency/confidence behavior, and hardware stop/shutdown have not yet been verified on the target Windows 11 webcam.
- Three.js is included as a future dependency; no 3D scene is part of M0.
- No backend, database, accounts, multiplayer, leaderboard, AI, or medical interpretation.

## Definition of done for M0

- SDK readiness passes on the target Windows 11 machine with the API key supplied through environment variables or a local ignored `.env`.
- Camera is discovered and selected using a verified camera ID.
- A physical test produces a decoded pulse measurement and confidence value from SDK output.
- UI displays only actual validated SDK data.
- Stop and shutdown release the camera/SDK resources.
- Missing key, no camera, low confidence, out-of-range BPM, invalid payload, and SDK errors are handled without fake data.
- The game signal becomes unavailable after 12 seconds without a fresh validated sample and never emits a fabricated intensity.
- A concise test report documents versions, commands, evidence, and unresolved issues.
