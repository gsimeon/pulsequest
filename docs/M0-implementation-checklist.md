# PulseQuest M0 implementation checklist

- [x] Confirm Node.js 24 LTS and npm versions (`node v24.19.0`, `npm 11.17.0`).
- [x] Install dependencies successfully on Windows 11 x64 (`npm install`).
- [x] Inspect SmartSpectra 3.5.0 declarations (`js/index.d.ts`, `js/messages/generated.d.ts`, `js/smartspectra.js`, `js/ffi.js`).
- [x] Verify exact constructor, camera discovery, camera selection, event, payload, and cleanup APIs.
- [x] Verify telemetry opt-out configuration (`enableTelemetry: false` -> `disable_telemetry: 1`).
- [x] Implement main-process adapter without exposing SDK or API key to renderer (`electron/main/SmartSpectraAdapter.ts`).
- [x] Add explicit camera consent, camera selection, and acquisition state (`src/App.tsx`).
- [ ] Verify actual webcam acquisition on physical Windows 11 hardware.
- [ ] Verify actual pulse and confidence decoding from a live physical webcam session.
- [x] Verify low-confidence, out-of-range (40–110 BPM), unstable, missing, and malformed payload handling in unit tests (`tests/SmartSpectraAdapter.test.ts`, mocked SDK).
- [ ] Verify stop and shutdown camera/resource cleanup with a live physical webcam session.
- [ ] Record physical test evidence and known limitations after live webcam verification.

Do not mark any item complete without evidence from the target machine.
