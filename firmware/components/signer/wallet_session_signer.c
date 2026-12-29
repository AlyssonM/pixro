#include "wallet_session_signer.h"

#include <esp_random.h>
#include <string.h>
#include <wally_bip32.h>
#include <wally_core.h>
#include <wally_crypto.h>

static uint8_t active_key[EC_PRIVATE_KEY_LEN];
static bool unlocked;


static void lock(void *context)
{
    (void)context;
    unlocked = false;
    (void)wally_bzero(active_key, sizeof(active_key));
}

static bool activate_seed(void *context, const uint8_t *seed, size_t seed_size,
                          uint8_t address[WALLET_VAULT_EVM_ADDRESS_SIZE])
{
    static const uint32_t path[] = {0x8000002c, 0x8000003c, 0x80000000, 0, 0};
    struct ext_key root = {0};
    struct ext_key leaf = {0};
    uint8_t pubkey[EC_PUBLIC_KEY_UNCOMPRESSED_LEN];
    uint8_t hash[EVM1559_DIGEST_SIZE];

    lock(context);
    if (!seed || seed_size != WALLET_VAULT_SEED_SIZE || !address) {
        return false;
    }
    uint8_t entropy[WALLY_SECP_RANDOMIZE_LEN];
    esp_fill_random(entropy, sizeof(entropy));
    const bool initialized = wally_init(0) == WALLY_OK
        && wally_secp_randomize(entropy, sizeof(entropy)) == WALLY_OK;
    (void)wally_bzero(entropy, sizeof(entropy));
    bool ready = initialized
        && bip32_key_from_seed(seed, seed_size, BIP32_VER_MAIN_PRIVATE, 0, &root) == WALLY_OK
        && bip32_key_from_parent_path(&root, path, sizeof(path) / sizeof(path[0]),
                                      BIP32_FLAG_KEY_PRIVATE, &leaf) == WALLY_OK
        && wally_ec_public_key_decompress(leaf.pub_key, sizeof(leaf.pub_key),
                                           pubkey, sizeof(pubkey)) == WALLY_OK;
    if (ready) {
        evm1559_keccak256(pubkey + 1, sizeof(pubkey) - 1, hash);
        memcpy(address, hash + sizeof(hash) - WALLET_VAULT_EVM_ADDRESS_SIZE,
               WALLET_VAULT_EVM_ADDRESS_SIZE);
        memcpy(active_key, leaf.priv_key + 1, sizeof(active_key));
        unlocked = true;
    }
    (void)wally_bzero(&root, sizeof(root));
    (void)wally_bzero(&leaf, sizeof(leaf));
    return ready;
}

static bool sign_digest(void *context, const uint8_t digest[EVM1559_DIGEST_SIZE],
                        uint8_t *parity, uint8_t r[32], uint8_t s[32])
{
    (void)context;
    uint8_t signature[EC_SIGNATURE_RECOVERABLE_LEN];
    if (!unlocked || !wallet_vault_session_ready() || !digest || !parity || !r || !s
        || wally_ec_sig_from_bytes(active_key, sizeof(active_key), digest,
                                   EVM1559_DIGEST_SIZE, EC_FLAG_ECDSA | EC_FLAG_RECOVERABLE,
                                   signature, sizeof(signature)) != WALLY_OK) {
        return false;
    }
    const uint8_t header = signature[0];
    if (header < 27 || header > 34 || ((header - 27) & 3) > 1) {
        return false;
    }
    *parity = (header - 27) & 1;
    memcpy(r, signature + 1, 32);
    memcpy(s, signature + 33, 32);
    return true;
}

const wallet_vault_signer_ops_t *companion_wallet_signer_ops(void)
{
    static const wallet_vault_signer_ops_t ops = {
        .activate_seed = activate_seed,
        .lock = lock,
    };
    return &ops;
}

const evm1559_crypto_backend_t *companion_wallet_signer_backend(void)
{
    static const evm1559_crypto_backend_t backend = {.sign_digest = sign_digest};
    return &backend;
}
