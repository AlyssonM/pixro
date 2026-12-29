# Build and package Pixro

Run from the repository root. Use a clean checkout of the revision you intend to distribute.

```powershell
npm ci
npm test
pio run -d firmware -e tdisplay
python tools/package-extension.py
Get-FileHash firmware/.pio/build/tdisplay/firmware.bin -Algorithm SHA256
```

The extension ZIP appears in `build/`. Extract it and select the directory containing `manifest.json` in the [extension manager](../extension/README.md). The firmware application alone is insufficient for a blank device. Follow the [first installation guide](../docs/getting-started.md).

Before publishing a release, verify the checksums, review dependency notices, match each binary to corresponding source and build scripts and run physical tests on a disposable board. Publish any required installation information. Keep local hardware identifiers, credentials and historical binaries out of public artifacts. See [distribution terms](../NOTICE.md).
