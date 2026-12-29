# Pixro internal security review

This is an English summary of the original defensive review and later remediation. The scope included the classic 4 MB ESP32 build, local vault and sessions, USB protocol, Windows scripts, gateway and browser extension. Severity reflects potential custody and authorization impact. These findings are not evidence of compromise or independent certification.

## High · Device integrity and physical access · open

The default [secure build](secure-build.md) adds build-time and startup checks. Physical validation and an update path remain open. The opt-in development build disables Secure Boot and flash encryption. The [partition map](../firmware/partitions.csv) uses ordinary NVS. The [vault](../firmware/components/vault/wallet_vault.c) encrypts recovery material with a PIN-derived key. The eight-digit PIN has limited entropy. Physical access to stored data or substitution of firmware can defeat assumptions about the on-device attempt counter, USB credential and trusted display. Checksums verify file integrity against a known digest only.

Before production, review a signed build, credential protection, recovery and installation rights on dedicated test devices. Do not provision irreversible security settings on a funded board. Require a tested migration, independent recovery and a documented update process.

## High · Incomplete signing review · restricted

Earlier typed-data handling received a structure hash from the host. The user could not verify the full meaning of the signature. Current firmware refuses EIP-712, including Permit2. [Personal-message review](../firmware/main/review.c) requires 1–320 renderable bytes. Spaces display as underscores. Literal underscores, control characters, newlines and unsupported glyphs are refused. Confirmation is checked against the session lifetime. Any future typed-data support needs full on-device interpretation and tests for truncated or ambiguous display.

## High with automation · Local client authorization · mitigated

Site approval in the extension and loopback binding alone cannot authenticate a native process. The [bridge](../gateway/local-bridge.mjs) requires a separate Bearer credential in autonomous mode, rejects browser origins in that mode and keeps health checks public on loopback. Rotate the client token by stopping the process and launching with a new token. Manual actions still require device approval. Windows account compromise remains in scope because DPAPI and environment secrets are accessible within that trust boundary.

## Medium · Session lifetime · revised

A previous build tied manual access to policy duration. The [current timer](../firmware/main/idle.h) renews a valid manual session for 60 minutes after a confirmed manual signature, clock update or policy activation. Status requests and automated operations do not renew it. A separate [agent grant](../components/agent_session/agent_session.c) can outlive manual access. Opening the menu after manual expiry disarms it. LOCK and reboot end both. Lock explicitly before leaving the device unattended.

## Medium · Robinhood checks · residual risk

The bridge and [network integration](../gateway/robinhood.mjs) check quotes, market hours, contracts and simulation on supported routes. A different client may omit host-only checks. The [device](../components/agent_policy/agent_policy.c) enforces its own token, pair, fee, amount and deadline rules and requires manual approval on chain 4663. Do not assume the device can independently validate market prices or RPC responses.

## Evidence and limits

The original review recorded gateway and policy tests and a local build. Later application-only updates verified the partition layout and compared NVS checksums before and after writing. The current [validation guide](../validation/README.md) covers repeatable checks. Mocked RPC results do not establish current contract behavior. Hardware tamper resistance, independent certification and end-to-end validation of a production build remain outstanding.
