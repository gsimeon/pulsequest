# PulseQuest M0 implementation checklist

- [x] Confirm Node.js 24 LTS and npm versions (`node v24.19.0`, `npm 11.17.0`).
- [x] Install dependencies successfully on the Windows 11 x64 development machine (`npm install`); physical sensing target is Windows 10 Pro 22H2.
- [x] Inspect SmartSpectra 3.6.0-rc.3 declarations and readiness API.
- [x] Verify exact constructor, camera discovery, camera selection, event, payload, and cleanup APIs.
- [x] Verify telemetry opt-out configuration (`enableTelemetry: false` -> `disable_telemetry: 1`).
- [x] Implement main-process adapter without exposing SDK or API key to renderer (`electron/main/SmartSpectraAdapter.ts`).
- [x] Add explicit camera consent, camera selection, and acquisition state (`src/App.tsx`).
- [x] Gate acquisition on RC3 device readiness and log credential-redacted failure diagnostics.
- [x] Add a game signal contract with a 12-second freshness timeout and no BPM-to-intensity mapping.
- [x] Add CI for typecheck, unit tests, and production build; hardware verification remains manual.
- [ ] Verify actual webcam acquisition on the target Windows 10 Pro 22H2 hardware.
- [ ] Verify actual pulse and confidence decoding from a live physical webcam session.
- [x] Verify low-confidence, out-of-range (40–110 BPM), unstable, missing, and malformed payload handling in unit tests (`tests/SmartSpectraAdapter.test.ts`, mocked SDK).
- [x] Verify signal availability, expiration, and reset behavior in unit tests (`electron/main/SignalProcessor.test.ts`).
- [ ] Verify stop and shutdown camera/resource cleanup with a live physical webcam session.
- [ ] Record physical test evidence and known limitations after live webcam verification.

Do not mark any item complete without evidence from the target machine.
