# Changelog

## Unreleased

- Added a Raspberry Pi / Docker gateway path with TCP serial relay from a Windows PC (Tailscale-only), Linux file-backed secrets, remote bridge bearer auth, multi-arch GHCR image, and an auto-updater with health-check rollback. Extension 1.3.0 can point at a remote host and send the bearer token. Firmware and device confirmation policy are unchanged.
- Added a build-only ESP32 revision 3+ profile with Secure Boot V2, Release-mode flash encryption, encrypted NVS and CI checks. PlatformIO now selects `tdisplay_secure` by default. Development uploads require an explicit `-e tdisplay`.

## 0.1.0-dev.1 · Developer Preview

- Introduced Pixro branding and English device screens, browser controls, CLI messages and documentation.
- Updated browser extension to 1.2.0 with Pixro provider discovery. Reload the extension and refresh open tabs.
- Kept the USB pairing transcript and existing Windows profiles compatible. Added Pixro configuration names and removed personal account defaults.
- Added the Press 01 screwless enclosure source, print model and regeneration instructions.
- Added public distribution notices, contributor guidance and automated build checks.
