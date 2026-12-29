![Pixro hardware wallet in graphite and mint, front and back](docs/assets/pixro-2a.png)

[![Release](https://img.shields.io/github/v/release/AlyssonM/pixro?include_prereleases&label=release&color=007ec6)](https://github.com/AlyssonM/pixro/releases) [![Extension](https://img.shields.io/badge/extension-v1.2.0-007ec6)](extension/README.md) [![Checks](https://img.shields.io/github/actions/workflow/status/AlyssonM/pixro/checks.yml?branch=main&label=checks)](https://github.com/AlyssonM/pixro/actions/workflows/checks.yml) [![Software license](https://img.shields.io/badge/software-GPL--3.0--only-97ca00)](LICENSE) [![Hardware license](https://img.shields.io/badge/hardware-CERN--OHL--S--2.0-97ca00)](LICENSES/CERN-OHL-S-2.0.txt)

# Pixro · Developer Preview

**An experimental EVM hardware wallet for people and software agents.** Import a recovery phrase on a LilyGO T-Display, review transactions on its screen and approve them with two buttons. An optional, time-limited policy lets a native agent request specific operations within limits you set on the device.

[Get started](docs/getting-started.md) · [Build the hardware](hardware/README.md) · [Browser extension](extension/README.md) · [Developer guide](docs/software.md) · [Security](SECURITY.md)

> **Developer Preview.** Use a disposable test account with no real funds. The project has had an internal review only. Start with the simulator or a dry run.

## Default firmware build

PlatformIO selects [`tdisplay_secure`](docs/secure-build.md) by default. It targets ESP32 revision 3.0 or later with **Secure Boot V2, Release-mode flash encryption and encrypted NVS**.

```sh
pio run -d firmware
python tests/check_secure_build.py
```

The build produces **unsigned images for external signing**. Direct upload is blocked. Compiling does not provision a device or change its eFuses. The secure layout is incompatible with existing development installations.

For a blank test board, the [development installation](docs/getting-started.md) requires an explicit `-e tdisplay`. That profile leaves Secure Boot and flash encryption off.

## Try Pixro

| Goal | Start here |
| --- | --- |
| Preview the controls | Download [the standalone simulator](docs/display.html) and open it locally. All data is simulated. |
| Build a wallet | Check the [parts list and pinout](hardware/README.md), then [flash a blank development board](docs/getting-started.md). |
| Print the enclosure | Build [Press 01](hardware/case/README.md) from editable source or use the included screwless 3MF prototype. |
| Connect a browser | Install [Pixro for Chrome or Edge](extension/README.md) and run the [local bridge](docs/local-bridge.md). |
| Integrate an agent | Review the [gateway CLI](gateway/README.md), [device policy](components/agent_policy/agent_policy.c) and [session limits](components/agent_session/agent_session.c). |
| Verify a build | See [validation](validation/README.md), [release packaging](release/README.md) and the [security review](docs/security-review.md). |

## On the device

![Pixro unlocked, locked, menu and transaction review screens with sample data](docs/display.png)

With USB-C on the right, **Top** cycles through options and cancels a review. **Bottom** selects an option or advances a review. Hold Bottom and release on the final page to approve. Check the network, amount and recipient on the device.

The manual session lasts 60 minutes. A confirmed manual signature, clock update or policy activation renews it. Balance checks and automatic signatures do not. An agent policy has a separate expiry. Select **LOCK** to end both.

## How it works

```text
Browser app → Pixro extension → local bridge ┐
                                            ├→ gateway ↔ authenticated USB ↔ Pixro
CLI or native agent ─────────────────────────┘     ↕
                                              network RPC
```

The gateway queries RPC endpoints, prepares transactions and broadcasts signed payloads. The ESP32 applies the device policy and signs locally. Robinhood Chain (4663) always requires manual confirmation. The firmware rejects typed-data signatures. See [supported networks and limits](docs/software.md) before connecting an app.

## Open development

[Contribute](CONTRIBUTING.md) · [Report a security issue](SECURITY.md) · [Roadmap](ROADMAP.md) · [Changes](CHANGELOG.md)

Pixro software is licensed under [GPL-3.0-only](LICENSE). The original [Press 01 enclosure](hardware/case) is licensed under [CERN-OHL-S-2.0](LICENSES/CERN-OHL-S-2.0.txt). See [licensing and attribution](NOTICE.md) and [brand policy](TRADEMARKS.md). The cover is concept artwork. The printable model has its own dimensions and fastening system.
