# PulseQuest — M0 starter

**Tagline:** Your heartbeat. Your mission. Your world.

This is a local-first Electron + React + Vite + TypeScript starter for the PulseQuest SmartSpectra SDK Challenge project.

## Current state — read this first

This starter includes:
- Electron desktop shell with context isolation, sandboxing, and no renderer Node access.
- React/Vite sensing-status interface.
- Narrow typed preload/IPC boundary.
- A deliberately incomplete `SmartSpectraAdapter` integration boundary.
- No simulated BPM values and no fake sensor success state.

**SmartSpectra acquisition is not implemented or verified in this starter.** The adapter must be completed against the installed `@smartspectra/node-sdk@3.5.0` TypeScript declarations and current official Node/Electron quickstart. Do not claim a real measurement until a physical camera test succeeds.

## Requirements

- Windows 11 x64
- Node.js 24 LTS recommended (Node.js 20+ minimum per current SDK docs)
- npm
- Git
- Antigravity IDE
- Presage SmartSpectra API key

## Setup in PowerShell

```powershell
node -v
npm -v
git --version

# From the project directory
npm install
```

Set the API key only in the current PowerShell session. Never commit it or paste it into source files:

```powershell
$env:PRESAGE_API_KEY = "YOUR_ACTUAL_API_KEY"
npm run dev
```

If you open a new terminal, set the environment variable again.

## M0 implementation order

1. Read the official SmartSpectra Node/Electron documentation:
   https://presagetech.com/docs/smartspectra-sdk/nodejs
2. Inspect installed package declarations and the official Electron quickstart.
3. Complete `electron/main/SmartSpectraAdapter.ts` using only verified SDK exports and event/payload types.
4. On Windows, discover available cameras and select by the discovered camera ID. Do not assume `.front` or `.back` camera selectors work.
5. Request pulse rate only if the SDK's documented API supports selecting that metric; otherwise use the documented cardio metric bundle and document the extra metrics requested.
6. Decode BPM and confidence from the actual documented payload. Reject invalid readings; never invent or silently substitute values.
7. Ensure stop and app shutdown release SDK resources.
8. Verify with a real webcam and physical user. Record observed limitations and test results.

Metrics guide:
https://presagetech.com/docs/smartspectra-sdk/nodejs/metrics

Telemetry and privacy:
https://presagetech.com/docs/smartspectra-sdk/telemetry-and-privacy

## Product and privacy constraints

- The pulse metric is a gradual game input, not a medical reading or a score of health, emotion, or personal worth.
- Do not label a high or low pulse as good/bad.
- The documented pulse result is averaged over a measurement window; do not design instant heartbeat-reactive mechanics.
- Ask for explicit camera consent before acquisition.
- Do not record or save raw camera video.
- Keep the API key in the Electron main process environment; never expose it to React or `VITE_*` variables.
- Disable SDK telemetry where the documented configuration supports it, and separately disclose any service/authentication traffic required for SDK operation.
- Game remains usable without sensing; invalid confidence must not produce fabricated game input.

## Known M0 limitations

- Camera discovery and SDK lifecycle are not wired yet.
- The interface is a scaffold, not evidence of a working sensor.
- Three.js is included as a future dependency but no 3D scene is part of M0.
- No backend, database, accounts, multiplayer, leaderboard, AI, or medical interpretation.

## Definition of done for M0

- SDK initializes on the target Windows 11 machine with the API key supplied through environment variables.
- Camera is discovered and selected using a verified camera ID.
- A physical test produces a decoded pulse measurement and confidence value from SDK output.
- UI displays only actual validated SDK data.
- Stop and shutdown release the camera/SDK resources.
- Missing key, no camera, low confidence, invalid payload, and SDK errors are handled without fake data.
- A concise test report documents versions, commands, evidence, and unresolved issues.
