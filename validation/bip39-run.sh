#!/usr/bin/env bash
set -eu
root="$(cd "$(dirname "$0")/.." && pwd)"
w="$root/firmware/components/libwally-core"
s="$root/firmware/components/signer"
gcc -O1 -DBUILD_ELEMENTS=1 -DBUILD_MINIMAL=1 -DECMULT_WINDOW_SIZE=8 -DHAVE_BUILTIN_POPCOUNT=1 \
  -I"$w" -I"$w/upstream" -I"$w/upstream/include" -I"$w/upstream/src" -I"$w/upstream/src/ccan" \
  -I"$w/upstream/src/secp256k1" -I"$w/upstream/src/secp256k1/src" -I"$w/upstream/src/secp256k1/include" \
  -I"$s" "$w/upstream/src/amalgamation/combined.c" "$s/evm1559.c" "$root/validation/bip39-vector.c" \
  -o /tmp/agent-bip39-vector
/tmp/agent-bip39-vector
