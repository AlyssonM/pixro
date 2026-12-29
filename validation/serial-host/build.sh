#!/bin/sh
set -eu
cd "$(dirname "$0")/../.."
: "${MBEDTLS_ROOT:?Set MBEDTLS_ROOT to the mbedTLS 3.6 source directory}"
: "${1:?Pass an output binary path outside the repository}"
m="$MBEDTLS_ROOT"
cc -std=c11 -O2 -ffunction-sections -fdata-sections -Wl,--gc-sections \
  -DMBEDTLS_CONFIG_FILE='"serial_host_config.h"' \
  -Ivalidation/serial-host -Ifirmware/main -I"$m/include" -I"$m/library" \
  validation/serial-host/harness.c firmware/main/serial_secure.c \
  "$m/library/aes.c" "$m/library/gcm.c" "$m/library/md.c" "$m/library/sha256.c" \
  "$m/library/block_cipher.c" "$m/library/cipher.c" "$m/library/cipher_wrap.c" \
  "$m/library/constant_time.c" "$m/library/platform_util.c" -o "$1"
