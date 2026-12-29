idf_component_register(
    SRCS "wallet_vault.c"
    INCLUDE_DIRS "."
    REQUIRES libwally-core nvs_flash mbedtls esp_system
)
