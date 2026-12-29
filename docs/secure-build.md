# Pixro secure build profile

**Build-only Developer Preview. Do not flash these files.** No device is provisioned by compiling this profile. No private key, production signature, pre-encrypted firmware or eFuse provisioning script is provided. PlatformIO selects this secure profile unless you explicitly choose the development environment.

| Property | tdisplay (opt-in development) | tdisplay_secure (default) |
| --- | --- | --- |
| Board | Classic ESP32 T-Display, 4 MB | Same board, ESP32 revision 3.0 or later |
| Secure Boot | Off | V2, RSA, external signing required |
| Flash encryption | Off | Release mode |
| Credential storage | Standard NVS with application vault protection | NVS encryption in addition to the application vault |
| UART ROM download | Standard development settings | Configured for permanent disablement on provisioning |
| PlatformIO upload | Available | Blocked |

## Build without a device

Install the [build dependencies](software.md). From the repository root run:

```sh
pio run -d firmware
python tests/check_secure_build.py
```

The PlatformIO warning about an unset encryption key is expected for this build. The compiler receives no production secrets. Generated configuration lives in `firmware/sdkconfig.tdisplay_secure` and artifacts in `firmware/.pio/build/tdisplay_secure/`. ESP-IDF caches settings. After changing defaults, start from a fresh checkout or move the generated secure configuration aside before rebuilding. Never store private keys under the repository.

The [profile defaults](../firmware/sdkconfig.secure.defaults) supplement the common ESP-IDF defaults. [Compile-time checks](../firmware/main/security_profile.h) reject incompatible settings. On secure builds the application checks Secure Boot and Release-mode flash encryption before opening NVS or starting USB wallet services. Failure stops initialization. The test inspects generated settings, partition records and space for signatures. It also verifies rejection of an upload target with a nonexistent port.

## Independent flash layout

| Item | Offset | Size |
| --- | --- | --- |
| Bootloader | `0x1000` | Up to the partition table, subject to chip limits |
| Partition table | `0x10000` | 4 KiB |
| NVS | `0x11000` | 24 KiB |
| Encrypted NVS key partition | `0x17000` | 4 KiB |
| PHY | `0x18000` | 4 KiB |
| Factory application | `0x20000` | 3968 KiB |

The NVS driver encrypts records. Only the key partition carries the explicit encrypted flag. The application and partition table are covered by flash encryption. See the [secure layout](../firmware/partitions-secure.csv).

**This is not an in-place upgrade.** The secure partition table overlaps the previous application. The old NVS location overlaps the new bootloader reservation. Never mix images, offsets or vault data from these profiles. The upload guard prevents accidental PlatformIO uploads, not direct writes with unrelated tools.

## Before any physical pilot

This profile deliberately has no turnkey provisioning path. A signed bootloader and application can trigger permanent eFuse changes. The ROM download policy can permanently disable serial reflashing. The factory-only layout offers no OTA recovery slot. Establish a verified update and recovery design, key custody, user installation rights, per-unit provisioning and independent recovery backups before a physical trial on a blank, expendable board. Do not use a funded device.

Build checks cannot validate actual chip revision, key protection, eFuse state, tamper resistance, update recovery or rejection of unauthorized images on hardware. Those tests and independent review remain open.

- [Espressif Secure Boot V2](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/security/secure-boot-v2.html)
- [ESP-IDF flash encryption](https://docs.espressif.com/projects/esp-idf/en/v5.5/esp32/security/flash-encryption.html)
- [ESP-IDF NVS encryption](https://docs.espressif.com/projects/esp-idf/en/v5.5/esp32/api-reference/storage/nvs_encryption.html)
