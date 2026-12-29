idf_component_register(SRCS "evm1559.c" "wallet_session_signer.c"
                       INCLUDE_DIRS "."
                       REQUIRES vault libwally-core esp_hw_support esp_rom)
