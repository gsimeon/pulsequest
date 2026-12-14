# PulseQuest M0 implementation checklist

- [ ] Confirm Node.js 24 LTS and npm versions.
- [ ] Install dependencies successfully on Windows 11 x64.
- [ ] Inspect SmartSpectra 3.5.0 declarations and official Electron sample.
- [ ] Verify exact constructor, camera discovery, camera selection, event, payload, and cleanup APIs.
- [ ] Verify telemetry opt-out configuration.
- [ ] Implement main-process adapter without exposing SDK or API key to renderer.
- [ ] Add explicit camera consent and acquisition state.
- [ ] Verify actual webcam acquisition.
- [ ] Verify actual pulse and confidence decoding.
- [ ] Verify low-confidence/invalid payload handling.
- [ ] Verify stop and shutdown cleanup.
- [ ] Record test evidence and known limitations.

Do not mark any item complete without evidence from the target machine.
