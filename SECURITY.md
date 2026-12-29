# Security policy

Pixro is experimental. No version is approved for holding real funds. Use a disposable account and test networks. Only the current development branch receives fixes.

Read the [internal security review](docs/security-review.md). The default [secure build](docs/secure-build.md) requires external signing and has no supported provisioning path yet. The opt-in development firmware lacks Secure Boot and flash encryption. A compromised computer or physical access to the board can undermine the setup. A PIN and a screen do not eliminate these risks.

## Reporting

Use GitHub Security → Report a vulnerability if private reporting is enabled. If unavailable, ask the maintainer for a private channel without posting technical details publicly. Include the affected revision, board revision, environment, impact and a minimal reproduction using synthetic data.

Never include seed words, PINs, keys, pairing codes, agent tokens, signed transactions, raw flash dumps or unredacted logs. Do not test with other users' devices or funds.
