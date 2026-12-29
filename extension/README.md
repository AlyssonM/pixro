# Pixro for Chrome and Edge

![Pixro popup and connection dialog in two separate simulated states](../docs/assets/extension.png)

The Manifest V3 extension announces Pixro through EIP-6963 and exposes an EIP-1193 provider. It has no build step. The USB connection runs in the [local bridge](../docs/local-bridge.md).

## Install

1. Open `chrome://extensions` or `edge://extensions` and enable **Developer mode**.
2. Select **Load unpacked** and choose the `extension` directory containing `manifest.json`. If upgrading the same directory, click **Reload**. Refresh open dApp tabs to replace the injected provider.
3. [Try a dry run](../docs/local-bridge.md#dry-run) or [pair Pixro](../docs/getting-started.md#pair-a-pc) and start the bridge from the project root.

```powershell
.\tools\start-bridge.ps1 -Port COM5 -Chain 11155111
```

Open the popup. Check bridge status, wallet address, active network and mode. If you change port 8788 in the launcher, set the same port in the popup. Review each requesting origin. Use **Connected sites** to revoke permissions. Installing from a new directory can create a new extension identity with separate settings.

## Permissions and data flow

- `inpage.js` runs on web pages for provider discovery. It announces `local.pixro.wallet` and preserves any existing default wallet.
- `content.js` relays requests between the page and the isolated extension context. The service worker `background.js` enforces origin approval and contacts loopback endpoints `/health` and `/rpc`.
- Storage keeps settings and authorized origins. The browser never needs recovery words, a PIN or an agent token. Approving a site lets it request signatures. Verify each operation on the display.
- The bridge rejects browser origins in autonomous mode. Typed signatures are disabled on the device.
