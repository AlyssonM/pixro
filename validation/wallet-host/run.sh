#!/usr/bin/env bash
set -eu
cd "$(dirname "$0")/../.."
: "${MBEDTLS_ROOT:?Set MBEDTLS_ROOT to the ESP-IDF mbedTLS source directory}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
w=firmware/components/libwally-core
s=firmware/components/signer
v=firmware/components/vault
m="$MBEDTLS_ROOT"
cc -O1 -ffunction-sections -fdata-sections -Wl,--gc-sections \
 -DBUILD_ELEMENTS=1 -DBUILD_MINIMAL=1 -DECMULT_WINDOW_SIZE=8 -DHAVE_BUILTIN_POPCOUNT=1 \
 -DMBEDTLS_CONFIG_FILE='"serial_host_config.h"' \
 -Ivalidation/wallet-host -Ivalidation/serial-host -I"$s" -I"$v" -Icomponents/agent_policy/include \
 -I"$m/include" -I"$m/library" -I"$w" -I"$w/upstream" -I"$w/upstream/include" -I"$w/upstream/src" \
 -I"$w/upstream/src/ccan" -I"$w/upstream/src/secp256k1" -I"$w/upstream/src/secp256k1/src" -I"$w/upstream/src/secp256k1/include" \
 validation/wallet-host/run.c "$w/upstream/src/amalgamation/combined.c" "$s/evm1559.c" "$s/wallet_session_signer.c" \
 "$v/wallet_vault.c" components/agent_policy/agent_policy.c \
 "$m"/library/{aes,gcm,md,sha256,block_cipher,cipher,cipher_wrap,constant_time,platform_util}.c -o "$tmp/wallet"
node validation/wallet-host/check.mjs "$tmp/wallet"
