#include "wallet_vault.h"

#include <string.h>

#include "esp_random.h"
#include "wally_core.h"
#include "wally_crypto.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "mbedtls/gcm.h"
#include "nvs.h"

#define VAULT_NAMESPACE "agent_vault"
#define VAULT_BLOB_KEY "seed_pin_v2"
#define VAULT_MAGIC "WVLT"
#define VAULT_FORMAT_VERSION 2u

#define MAGIC_OFFSET 0u
#define VERSION_OFFSET 4u
#define SALT_OFFSET 5u
#define SALT_SIZE 16u
#define NONCE_OFFSET (SALT_OFFSET + SALT_SIZE)
#define NONCE_SIZE 12u
#define CIPHERTEXT_OFFSET (NONCE_OFFSET + NONCE_SIZE)
#define TAG_OFFSET (CIPHERTEXT_OFFSET + WALLET_VAULT_SEED_SIZE)
#define TAG_SIZE 16u
#define AAD_SIZE (SALT_OFFSET + SALT_SIZE)
#define BLOB_SIZE (TAG_OFFSET + TAG_SIZE)

#define LIFETIME_MAX_US INT64_C(300000000)

static wallet_vault_signer_ops_t active_signer;
static uint8_t active_address[WALLET_VAULT_EVM_ADDRESS_SIZE];
static bool active_session;

static void wipe(void *memory, size_t size)
{
    volatile uint8_t *p = (volatile uint8_t *)memory;
    while (size-- != 0u) {
        *p++ = 0;
    }
}

static bool read_pin(const uint8_t *payload, size_t size, uint8_t pin[WALLET_PIN_SIZE])
{
    if (!payload || size != WALLET_PIN_SIZE) return false;
    for (size_t i=0; i<size; ++i)
        if (payload[i] < '0' || payload[i] > '9') return false;
    memcpy(pin, payload, size);
    return true;
}

static bool derive_wrapping_key(const uint8_t pin[WALLET_PIN_SIZE],
                                const uint8_t salt[SALT_SIZE], uint8_t key[32])
{
    return wally_pbkdf2_hmac_sha256(pin, WALLET_PIN_SIZE, salt, SALT_SIZE,
                                    0, 100000, key, 32) == WALLY_OK;
}

static bool open_vault(nvs_open_mode_t mode, nvs_handle_t *handle)
{
    return nvs_open(VAULT_NAMESPACE, mode, handle) == ESP_OK;
}

bool wallet_vault_is_provisioned(void)
{
    nvs_handle_t handle;
    if (!open_vault(NVS_READONLY, &handle)) return false;
    uint8_t blob[BLOB_SIZE] = {0};
    size_t size = sizeof(blob);
    const esp_err_t err = nvs_get_blob(handle, VAULT_BLOB_KEY, blob, &size);
    const bool valid = err == ESP_OK && size == sizeof(blob) &&
        memcmp(blob + MAGIC_OFFSET, VAULT_MAGIC, sizeof(VAULT_MAGIC) - 1u) == 0 &&
        blob[VERSION_OFFSET] == VAULT_FORMAT_VERSION;
    wipe(blob, sizeof(blob));
    nvs_close(handle);
    return valid;
}

static bool encrypt_seed(const uint8_t secret[WALLET_PIN_SIZE],
                         const uint8_t seed[WALLET_VAULT_SEED_SIZE],
                         uint8_t blob[BLOB_SIZE])
{
    uint8_t key[32] = {0};
    mbedtls_gcm_context gcm;
    bool ok = false;

    memcpy(blob + MAGIC_OFFSET, VAULT_MAGIC, sizeof(VAULT_MAGIC) - 1u);
    blob[VERSION_OFFSET] = VAULT_FORMAT_VERSION;
    esp_fill_random(blob + SALT_OFFSET, SALT_SIZE);
    esp_fill_random(blob + NONCE_OFFSET, NONCE_SIZE);
    if (!derive_wrapping_key(secret, blob + SALT_OFFSET, key)) goto cleanup;

    mbedtls_gcm_init(&gcm);
    if (mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, key, 256u) == 0 &&
        mbedtls_gcm_crypt_and_tag(&gcm, MBEDTLS_GCM_ENCRYPT, WALLET_VAULT_SEED_SIZE,
                                  blob + NONCE_OFFSET, NONCE_SIZE, blob, AAD_SIZE,
                                  seed, blob + CIPHERTEXT_OFFSET, TAG_SIZE,
                                  blob + TAG_OFFSET) == 0) {
        ok = true;
    }
    mbedtls_gcm_free(&gcm);

cleanup:
    wipe(key, sizeof(key));
    if (!ok) wipe(blob, BLOB_SIZE);
    return ok;
}

static bool decrypt_seed(const uint8_t secret[WALLET_PIN_SIZE],
                         const uint8_t blob[BLOB_SIZE],
                         uint8_t seed[WALLET_VAULT_SEED_SIZE])
{
    uint8_t key[32] = {0};
    mbedtls_gcm_context gcm;
    bool ok = false;

    if (memcmp(blob + MAGIC_OFFSET, VAULT_MAGIC, sizeof(VAULT_MAGIC) - 1u) != 0 ||
        blob[VERSION_OFFSET] != VAULT_FORMAT_VERSION ||
        !derive_wrapping_key(secret, blob + SALT_OFFSET, key)) {
        goto cleanup;
    }

    mbedtls_gcm_init(&gcm);
    if (mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, key, 256u) == 0 &&
        mbedtls_gcm_auth_decrypt(&gcm, WALLET_VAULT_SEED_SIZE,
                                 blob + NONCE_OFFSET, NONCE_SIZE, blob, AAD_SIZE,
                                 blob + TAG_OFFSET, TAG_SIZE,
                                 blob + CIPHERTEXT_OFFSET, seed) == 0) {
        ok = true;
    }
    mbedtls_gcm_free(&gcm);

cleanup:
    wipe(key, sizeof(key));
    if (!ok) wipe(seed, WALLET_VAULT_SEED_SIZE);
    return ok;
}

bool wallet_vault_provision_seed_pin(const uint8_t *payload, size_t payload_size,
                           const uint8_t provided_seed[WALLET_VAULT_SEED_SIZE],
                           wallet_vault_confirm_fn confirm, int64_t lifetime_us)
{
    uint8_t secret[WALLET_PIN_SIZE] = {0};
    uint8_t seed[WALLET_VAULT_SEED_SIZE] = {0};
    uint8_t blob[BLOB_SIZE] = {0};
    nvs_handle_t handle;
    bool opened = false;
    bool ok = false;

    if (!provided_seed || !read_pin(payload, payload_size, secret) ||
        !open_vault(NVS_READWRITE, &handle)) goto cleanup;
    opened = true;

    size_t existing_size = 0;
    const esp_err_t existing = nvs_get_blob(handle, VAULT_BLOB_KEY, NULL, &existing_size);
    if (existing == ESP_OK || existing != ESP_ERR_NVS_NOT_FOUND) goto cleanup;
    if (!confirm || lifetime_us <= 0 || lifetime_us > LIFETIME_MAX_US ||
        !confirm(lifetime_us)) goto cleanup;

    memcpy(seed, provided_seed, sizeof(seed));
    if (!encrypt_seed(secret, seed, blob) ||
        nvs_set_blob(handle, VAULT_BLOB_KEY, blob, sizeof(blob)) != ESP_OK ||
        nvs_commit(handle) != ESP_OK) {
        (void)nvs_erase_key(handle, VAULT_BLOB_KEY);
        (void)nvs_commit(handle);
        goto cleanup;
    }
    ok = true;

cleanup:
    if (opened) nvs_close(handle);
    wipe(secret, sizeof(secret));
    wipe(seed, sizeof(seed));
    wipe(blob, sizeof(blob));
    return ok;
}

bool wallet_vault_unlock_pin(const uint8_t *payload, size_t payload_size,
                            const wallet_vault_signer_ops_t *signer)
{
    uint8_t secret[WALLET_PIN_SIZE] = {0};
    uint8_t seed[WALLET_VAULT_SEED_SIZE] = {0};
    uint8_t blob[BLOB_SIZE] = {0};
    uint8_t address[WALLET_VAULT_EVM_ADDRESS_SIZE] = {0};
    nvs_handle_t handle;
    bool opened = false;
    bool activated = false;
    bool ok = false;

    if (signer == NULL || signer->activate_seed == NULL || signer->lock == NULL ||
        !read_pin(payload, payload_size, secret) ||
        !open_vault(NVS_READWRITE, &handle)) goto cleanup;
    opened = true;

    // Reserve the attempt before decryption. A reboot repeats the delay.
    uint8_t attempts = 0;
    esp_err_t err = nvs_get_u8(handle, "attempts", &attempts);
    if (err != ESP_OK && err != ESP_ERR_NVS_NOT_FOUND) goto cleanup;
    if (attempts > 9) goto cleanup;
    if (attempts >= 3) vTaskDelay(pdMS_TO_TICKS(1000u << (attempts - 3)));
    if (nvs_set_u8(handle, "attempts", attempts < 9 ? attempts + 1 : 9) != ESP_OK ||
        nvs_commit(handle) != ESP_OK) goto cleanup;
    size_t size = sizeof(blob);
    if (nvs_get_blob(handle, VAULT_BLOB_KEY, blob, &size) != ESP_OK ||
        size != sizeof(blob) || !decrypt_seed(secret, blob, seed) ||
        nvs_set_u8(handle, "attempts", 0) != ESP_OK || nvs_commit(handle) != ESP_OK)
        goto cleanup;

    /* An authenticated PIN unlock replaces the prior signer session. */
    wallet_vault_lock();
    if (!signer->activate_seed(signer->context, seed, sizeof(seed), address)) {
        signer->lock(signer->context);
        goto cleanup;
    }
    activated = true;
    active_signer = *signer;
    memcpy(active_address, address, sizeof(active_address));
    active_session = true;
    ok = true;

cleanup:
    if (opened) nvs_close(handle);
    if (!ok && activated) signer->lock(signer->context);
    wipe(secret, sizeof(secret));
    wipe(seed, sizeof(seed));
    wipe(blob, sizeof(blob));
    wipe(address, sizeof(address));
    return ok;
}

bool wallet_vault_session_ready(void)
{
    return active_session;
}

bool wallet_vault_session_address(uint8_t address[WALLET_VAULT_EVM_ADDRESS_SIZE])
{
    if (!active_session || address == NULL) return false;
    memcpy(address, active_address, sizeof(active_address));
    return true;
}

void wallet_vault_lock(void)
{
    if (active_session && active_signer.lock != NULL) {
        active_signer.lock(active_signer.context);
    }
    wipe(&active_signer, sizeof(active_signer));
    wipe(active_address, sizeof(active_address));
    active_session = false;
}
