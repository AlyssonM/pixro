# Set up Pixro

Use a classic [LilyGO T-Display](../hardware/README.md), a data-capable USB-C cable and a Windows PC. Install the [development tools](software.md) and run PowerShell in the repository root. Replace COM5 throughout with your port.

```powershell
npm ci
npm test
pio device list
```

## Build the default secure profile

Run `pio run -d firmware` and then `python tests/check_secure_build.py`. This is a [build-only profile](secure-build.md) for ESP32 revision 3.0 or newer. It requires external signing. Do not flash these files.

## First installation on a blank board

These steps explicitly select `tdisplay` for testing without Secure Boot, flash encryption or NVS encryption. Do not substitute the [secure build](secure-build.md) in upload commands.

Skip flashing and import if you already have a configured device. The upload command writes the bootloader, partition table and application. Use only a blank test board. Never erase a device containing your only copy of a wallet.

Close serial monitors, release both buttons and check the port.

```powershell
pio run -d firmware -e tdisplay
pio run -d firmware -e tdisplay -t upload --upload-port COM5
```

Wait for **SETUP / Import seed**. For existing hardware, verify your independent recovery backup and [partition layout](../firmware/partitions.csv) before considering any update.

## Import a test wallet

1. With USB-C on the right, press either button. Top cycles through options. Bottom selects. Hold Top for at least 0.8 seconds to go back during entry. Press both to cancel. Entry times out after 90 seconds of inactivity.
2. Choose **IMPORT SEED** and select 12 or 24 English BIP39 words. Enter a prefix and select **USE** when the correct word appears. At **BAD CHECKSUM**, press Bottom to retry the last word or go back further.
3. Select **NONE** for no passphrase. Otherwise enter the exact BIP39 passphrase, including capitalization and spaces, then choose **DONE**. Only printable ASCII up to 128 characters is supported. A different passphrase produces a different wallet.
4. Set and repeat an eight-digit PIN. The initial digit is randomized at each position. Verify the full address independently. To save, hold Bottom for one second and release. Top cancels. Saving locks the device.
5. Choose **UNLOCK** to start a session and **LOCK** to revoke manual and agent access.

Enter recovery words and passphrases only on the device. Import cannot overwrite an existing vault. There is no USB PIN recovery. Keep independent backups of the recovery phrase and passphrase. Use the [public test vector](../validation/README.md) only for testing.

## Pair a PC

Skip this step if the PC is already paired. Pairing a new PC revokes the previous USB credential.

```powershell
.\tools\owner-setup.ps1 pair -Port COM5
```

Unlock the device and select **PAIR USB**. Compare both groups of four characters on both screens. If every character matches, hold Bottom for one second and release. Otherwise cancel with Top. The comparison expires after two minutes. Leave the cable connected until the PC confirms the save. Pairing locks the wallet.

The Windows helper protects the USB credential with DPAPI in `%LOCALAPPDATA%\Pixro-TDisplay\serial.dpapi`. Existing profiles are detected automatically if the new file is absent. Repeat pairing if the credential cannot be recovered.

## Reconnect

Unlock the device. Run these commands in the same PowerShell process. Confirm the clock only after checking the displayed time. Time-sensitive operations need a new clock setting after each reboot.

```powershell
.\tools\owner-setup.ps1 connect -Port COM5
node gateway/cli.mjs status
node gateway/owner.mjs set_time
```

Close that terminal when done to clear its environment. Start the [browser bridge](local-bridge.md) in a separate terminal after other serial clients have exited. Only one process may use the port at a time.

## Robinhood Chain

Chain 4663 (0x1237) is a mainnet. Select it in the extension or pass `-Chain 4663` to the bridge. Use `-RobinhoodRpc` to override the default if `ROBINHOOD_RPC_URL` is unset. The [device policy](../components/agent_policy/agent_policy.c) limits tokens, pairs, fees, allowances and swap deadlines. The [gateway](../gateway/robinhood.mjs) adds price, market-hours, contract and simulation checks. Device approval is mandatory. Mock tests do not verify current deployments or market conditions.
