# Local bridge

The [extension](../extension/README.md) forwards EIP-1193 calls to `http://127.0.0.1:8788/rpc`. The [bridge](../gateway/local-bridge.mjs) decodes requests with the [transaction decoder](../gateway/tx-decoder.mjs), queries the chain and requests a signature over authenticated USB.

## Dry run

Install dependencies with `npm ci`. Run this command in PowerShell using a public test address. No device is needed. The bridge can still contact an external RPC provider.

```powershell
.\tools\start-bridge.ps1 -DryRun -Address 0x9858EfFD232B4033E47d90003D41EC34EcaEda94
```

In another terminal run `node web/serve.mjs`. Open `http://localhost:8787/swap.html`, choose **Connect wallet** and select **Pixro**. A dry run returns the decoded plan without signing or broadcasting. Stop both processes with Ctrl+C.

## Device mode

[Pair the device](getting-started.md#pair-a-pc) and close all other serial clients. Substitute the detected port. The launcher removes the serial credential from its process environment on normal exit.

```powershell
.\tools\start-bridge.ps1 -Port COM5 -Chain 11155111
```

See [networks](software.md#networks) or run `.\tools\start-bridge.ps1 -Help`. Robinhood Chain requires manual approval.

## Signing restrictions

- Personal messages require device approval. The firmware accepts 1–320 fully displayable bytes, renders spaces as underscores and rejects literal underscores, newlines and unsupported characters. Many multi-line login prompts are incompatible.
- Firmware rejects EIP-712 typed data including Permit2. The bridge rejects raw `eth_sign`.
- Use manual mode with browsers. Native agent mode requires a physically armed session and a separate `PIXRO_AGENT_TOKEN` consisting of 32 random bytes encoded as 64 lowercase hexadecimal characters. Pass it through a secret manager and send it as a Bearer token. Never share it with the extension. Autonomous requests with a browser Origin are rejected. Stop the bridge and rotate its token to revoke client access.
- Token and spender allowlists, approval bounds and operation-specific limits apply. For supported Uniswap liquidity operations use WETH. Unsupported multicalls are refused. Deadline adjustment is subject to network-specific bounds. Use `-NoClampDeadline` to reject overly long deadlines. See [gateway operations](../gateway/README.md).
