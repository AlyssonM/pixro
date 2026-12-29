#pragma once

#include <stdbool.h>
#include "sdkconfig.h"
#ifdef PIXRO_SECURE_BUILD
#include "esp_secure_boot.h"
#include "esp_flash_encrypt.h"

#if !CONFIG_SECURE_BOOT || !CONFIG_SECURE_BOOT_V2_ENABLED || CONFIG_ESP32_REV_MIN_FULL < 300 \
    || !CONFIG_SECURE_FLASH_ENC_ENABLED || !CONFIG_SECURE_FLASH_ENCRYPTION_MODE_RELEASE \
    || !CONFIG_SECURE_DISABLE_ROM_DL_MODE || !CONFIG_NVS_SEC_KEY_PROTECT_USING_FLASH_ENC \
    || !CONFIG_NVS_ENCRYPTION || CONFIG_PARTITION_TABLE_OFFSET != 0x10000 \
    || CONFIG_SECURE_BOOT_INSECURE || CONFIG_SECURE_BOOT_BUILD_SIGNED_BINARIES \
    || CONFIG_SECURE_BOOT_FLASH_BOOTLOADER_DEFAULT || CONFIG_SECURE_BOOT_ALLOW_JTAG \
    || CONFIG_SECURE_FLASH_UART_BOOTLOADER_ALLOW_ENC || CONFIG_SECURE_FLASH_UART_BOOTLOADER_ALLOW_DEC \
    || CONFIG_SECURE_FLASH_UART_BOOTLOADER_ALLOW_CACHE
#error "Pixro security configuration mismatch. Regenerate the secure SDK configuration."
#endif

static inline bool pixro_security_ready(void) {
    return esp_secure_boot_enabled() && esp_flash_encryption_enabled()
        && esp_get_flash_encryption_mode() == ESP_FLASH_ENC_MODE_RELEASE;
}
#else
#if CONFIG_SECURE_BOOT || CONFIG_SECURE_FLASH_ENC_ENABLED || CONFIG_NVS_ENCRYPTION
#error "Hardware protection is restricted to the dedicated Pixro secure profile."
#endif
#endif
