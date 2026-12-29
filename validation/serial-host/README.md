# Host serial interoperability

This test compiles the actual firmware `serial_secure.c` with Mbed TLS 3.6 and stub UART/NVS. It uses local pipes and Linux PTYs. No ESP, wallet key, blockchain connection, or real transaction is involved. The PTY harness returns a dummy address and successful owner responses, so it does not test physical approval or wallet provisioning.

Run on Linux or WSL with a C compiler, Python 3, Node.js, and the repository's `npm ci` dependencies installed. Set `MBEDTLS_ROOT` to the Mbed TLS source tree, for example the `components/mbedtls/mbedtls` directory from ESP-IDF 5.5.

```sh
export MBEDTLS_ROOT=/path/to/mbedtls
export SERIAL_HARNESS=/tmp/agent-serial-harness
sh validation/serial-host/build.sh "$SERIAL_HARNESS"
node validation/serial-host/interop.mjs
python3 validation/serial-host/pty-cli.py
```

The pipe test covers the gateway's normal request flow, UTF-8 payloads, failed authentication, tampering, multiple sequence numbers and replay rejection. The PTY test uses the actual serialport binding and interactive CLI entry points. Test credentials are public fixtures. Firmware policy, cryptographic signing and wallet initialization are tested separately.
