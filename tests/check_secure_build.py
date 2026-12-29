"""Check the generated security configuration, partition binary and upload guard."""
import json
from pathlib import Path
import struct
import subprocess

root = Path(__file__).resolve().parents[1]
build = root / "firmware/.pio/build/tdisplay_secure"
config = json.loads((build / "config/sdkconfig.json").read_text(encoding="utf8"))


def require(ok, message):
    if not ok:
        raise SystemExit(message)


for key in (
    "SECURE_BOOT", "SECURE_BOOT_V2_ENABLED", "SECURE_BOOT_V2_RSA_ENABLED",
    "SECURE_SIGNED_ON_BOOT", "SECURE_SIGNED_ON_UPDATE", "SECURE_DISABLE_ROM_DL_MODE",
    "SECURE_FLASH_ENC_ENABLED", "SECURE_FLASH_ENCRYPTION_MODE_RELEASE",
    "NVS_ENCRYPTION", "NVS_SEC_KEY_PROTECT_USING_FLASH_ENC", "PARTITION_TABLE_CUSTOM",
):
    require(config.get(key) is True, f"Missing safeguard {key}")

for key in (
    "SECURE_BOOT_BUILD_SIGNED_BINARIES", "SECURE_BOOT_FLASH_BOOTLOADER_DEFAULT",
    "SECURE_BOOT_INSECURE", "SECURE_BOOT_ALLOW_JTAG", "SECURE_INSECURE_ALLOW_DL_MODE",
    "SECURE_FLASH_ENCRYPTION_MODE_DEVELOPMENT", "SECURE_FLASH_UART_BOOTLOADER_ALLOW_ENC",
    "SECURE_FLASH_UART_BOOTLOADER_ALLOW_DEC", "SECURE_FLASH_UART_BOOTLOADER_ALLOW_CACHE",
):
    require(not config.get(key), f"Unexpected option {key}")

require(config["ESP32_REV_MIN_FULL"] == 300, "ESP32 ECO3 required")
require(config["PARTITION_TABLE_OFFSET"] == 0x10000, "Wrong table offset")
require(config["PARTITION_TABLE_FILENAME"] == "partitions-secure.csv", "Wrong CSV")
rows = []
for magic, kind, subtype, offset, size, name, flags in struct.iter_unpack(
        "<HBBII16sI", (build / "partitions.bin").read_bytes()):
    if magic == 0x50AA:
        rows.append((name.rstrip(b"\0").decode(), kind, subtype, offset, size, flags))
require(rows == [
    ("nvs", 1, 2, 0x11000, 0x6000, 0),
    ("nvs_keys", 1, 4, 0x17000, 0x1000, 1),
    ("phy_init", 1, 1, 0x18000, 0x1000, 0),
    ("factory", 0, 0, 0x20000, 0x3E0000, 0),
], f"Unexpected partition layout {rows}")
for filename, capacity in (("bootloader.bin", 0xF000), ("firmware.bin", 0x3E0000)):
    size = (build / filename).stat().st_size
    require(0 < size and size + 4096 <= capacity, f"No signature space for {filename}")

# Never autodetect a device. Reject before transport setup.
probe = subprocess.run(
    ["pio", "run", "-d", "firmware", "-e", "tdisplay_secure", "-t", "upload",
     "--upload-port", "PIXRO_NO_DEVICE"], cwd=root, capture_output=True, text=True,
)
require(probe.returncode != 0 and "Pixro secure profile is build-only" in
        probe.stdout + probe.stderr, "Upload guard did not reject the target")
print("Secure configuration, partition layout, signature space and upload guard verified.")
