idf_component_register(SRCS "main.c" "serial_secure.c" "local_ui.c" "review.c"
                       INCLUDE_DIRS "."
                       REQUIRES signer vault libwally-core agent_policy agent_session
                                json driver
                                esp_timer nvs_flash mbedtls bootloader_support)
