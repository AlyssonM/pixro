# Validation

Run these commands from the repository root after [installing dependencies](../docs/software.md). The C examples use Zig through uvx. None of these commands flash a device.

```powershell
npm test
pio run -d firmware
python tests/check_secure_build.py
New-Item -ItemType Directory -Force build | Out-Null
uvx --from ziglang python-zig cc -Ifirmware/main -Ifirmware/components/vault -Ifirmware/components/libwally-core/upstream/include tests/test_word_picker.c -o build/test_picker.exe
.\build\test_picker.exe
uvx --from ziglang python-zig cc -Icomponents/agent_policy/include components/agent_policy/agent_policy.c tests/policy_fixture.c -o build/check_policy.exe
.\build\check_policy.exe
```

## Public test vector

For a dedicated test board only, use eleven copies of the word **abandon** followed by **about** with no passphrase. The expected EVM address is `0x9858EfFD232B4033E47d90003D41EC34EcaEda94`. Never send funds to this publicly known account. Cancel at address review to test derivation without saving. Test persistence only on a blank board. Reboot after saving, try an incorrect PIN and then the correct PIN. Check the address with the CLI and reject a testnet request. The host word picker uses simulated events and stub derivation.

## Optional Linux or WSL checks

Adjust the Mbed TLS path to your installed SDK. See the [serial harness](serial-host/README.md) for prerequisites.

~~~sh
export MBEDTLS_ROOT=/path/to/framework-espidf/components/mbedtls/mbedtls
cc -std=c11 -Wall -Wextra -Werror -fsanitize=undefined components/agent_session/agent_session.c tests/test_session.c -o /tmp/agent-session-test
/tmp/agent-session-test
bash validation/bip39-run.sh
node validation/interop.mjs
bash validation/wallet-host/run.sh
export SERIAL_HARNESS=/tmp/agent-serial-harness
sh validation/serial-host/build.sh "$SERIAL_HARNESS"
node validation/serial-host/interop.mjs
python3 validation/serial-host/pty-cli.py
~~~

## Rebuild the display preview

Run from the project root with a C compiler and Node.js installed. The sample account is public. On Windows, use the executable name produced by your compiler.

~~~sh
mkdir -p build
cc -Ifirmware/main tests/display_preview.c -o build/display_preview
./build/display_preview
node tools/render-display.mjs --extension
~~~

This regenerates the HTML simulator, the PNG screen sheet and the two extension bitmaps. Omit the last flag to skip extension assets.
