# Pixro hardware

## Parts

| Qty | Item | Specification |
| --- | --- | --- |
| 1 | LilyGO T-Display classic | ESP32, 4 MB flash, 1.14-inch ST7789 display and two onboard switches |
| 1 | USB-C data cable | Power and serial data |
| 1 | Optional [Press 01 enclosure](case/README.md) | Two printed shells and two captive buttons. No screws or glue. |

Use a board without soldered header pins. The S3 and AMOLED boards need different firmware and mechanical designs. No camera, microphone, PSRAM or external wiring is required.

## Pinout

View the display in landscape orientation with USB-C on the right. Leave both buttons released at boot.

| Function | GPIO | Behavior |
| --- | --- | --- |
| Top | 35 | Next option or cancel review |
| Bottom | 0 | Select or hold to confirm |
| MOSI / SCLK / CS | 19 / 18 / 5 | 240 × 135 SPI display at 26 MHz |
| DC / reset / backlight | 16 / 23 / 4 | Display control |

[Display driver](../firmware/main/local_ui.c) · [USB serial](../firmware/main/serial_secure.c) at 115200 bit/s, 8N1. Use one serial client at a time.

## Development flash layout

The [secure build](../docs/secure-build.md) uses incompatible offsets. Never mix the two layouts.

| Region | Offset | Size |
| --- | --- | --- |
| Vault and pairing data in NVS | `0x9000` | 24 KiB |
| PHY data | `0xF000` | 4 KiB |
| Application | `0x10000` | 4032 KiB |

The bootloader starts at `0x1000` and the [partition table](../firmware/partitions.csv) at `0x8000`. Erasing flash destroys the local vault and pairing data. The [LilyGO board](https://github.com/Xinyuan-LilyGO/TTGO-T-Display) is a separately sourced module. The Pixro hardware license covers the enclosure design only.
