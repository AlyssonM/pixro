# Software and dependencies

| Component | Reference version | Role |
| --- | --- | --- |
| Windows with PowerShell | DPAPI under the current user | USB credential and local helpers |
| Node.js with npm | 22.15 or newer | CLI, RPC bridge, tests and simulator generation |
| ethers | 6.18.0 | Account, ABI and network operations |
| serialport | 13.0.0 | USB serial transport |
| PlatformIO Core | 6.2.0 | Firmware build |
| Espressif 32 / ESP-IDF | 6.12.0 / 5.5.0 | Classic ESP32 board target |
| Chrome or Edge | Manifest V3 | Optional browser integration |
| C compiler and Python | See [validation](../validation/README.md) and [CAD](../hardware/case/README.md) | Host tests and enclosure design |

Run `npm ci` from the root. The [lockfile](../package-lock.json) pins JavaScript packages. PlatformIO reads [platformio.ini](../firmware/platformio.ini) and [dependencies.lock](../firmware/dependencies.lock). The first build downloads tools. ESP-IDF supplies FreeRTOS, mbedTLS and peripheral drivers. The [embedded components](../firmware/components) include libwally-core and secp256k1. The optional Sepolia [demo](../web/swap.html) imports ethers 6.13.5 from jsDelivr.

## Architecture

- [Firmware](../firmware/main) implements the display, BIP39 entry, review and serial transport. The [vault](../firmware/components/vault) uses AES-256-GCM and PBKDF2-HMAC-SHA256. The [signer](../firmware/components/signer/wallet_session_signer.c) derives `m/44'/60'/0'/0/0`. Other paths may produce different accounts.
- [Shared components](../components) implement allowed operations and agent budgets. [Gateway](../gateway) handles network preparation and RPC. [Tools](../tools) launch the local helpers.
- [Extension](../extension) provides EIP-1193 and EIP-6963. [Bridge](local-bridge.md) listens on loopback port 8788 by default.
- [Host tests](../tests) and [integration checks](../validation) complement Node tests under gateway. [Build artifacts](../release/README.md) and [hardware](../hardware) are documented separately.

## Networks

The [launcher](../tools/start-bridge.ps1) supports Ethereum Sepolia (11155111), Base Sepolia (84532), BNB Chain Testnet (97), Base (8453), Arbitrum One (42161), BNB Smart Chain (56), Polygon (137) and Robinhood Chain (4663). Available actions depend on the [firmware policy](../components/agent_policy/agent_policy.c). Typed signatures including Permit2 are disabled.

## Compatibility

The USB pairing transcript keeps its original versioned labels. The launcher can read an existing Windows USB profile. Older native agent token settings remain a fallback. Set `PIXRO_AGENT_TOKEN` for new deployments. Optional Aster and Hyperliquid utilities preserve existing agent key directories. Pass the public account explicitly with `-User` or `--user`. The Node clients also accept `PIXRO_ADDRESS`. These utilities may use independent agent keys. Strategies requiring device EIP-712 approval cannot complete on this firmware.
