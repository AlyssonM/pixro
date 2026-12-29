#ifndef COMPANION_WALLET_VAULT_H
#define COMPANION_WALLET_VAULT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define WALLET_PIN_SIZE 8u
#define WALLET_VAULT_SEED_SIZE 64u
#define WALLET_VAULT_EVM_ADDRESS_SIZE 20u
typedef bool (*wallet_vault_confirm_fn)(int64_t lifetime_us);

/* Implement this in the signer boundary, not in Buddy/orchestration. The
 * seed is borrowed only for this call and is wiped by the vault afterward.
 * activate_seed must install/use it in Jade/libwally and return the EVM
 * account address. lock must clear the signer's active key material. */
typedef struct {
    void *context;
    bool (*activate_seed)(void *context, const uint8_t *seed, size_t seed_size,
                          uint8_t evm_address[WALLET_VAULT_EVM_ADDRESS_SIZE]);
    void (*lock)(void *context);
} wallet_vault_signer_ops_t;

/* Returns true only when the encrypted seed record exists in NVS. The app
 * owns NVS initialization; this component never erases/reinitializes NVS. */
bool wallet_vault_is_provisioned(void);

/* Provision an externally derived BIP-39 seed. The caller owns and wipes it.
 * Confirmation is mandatory and the existing record is never overwritten. */
bool wallet_vault_provision_seed_pin(const uint8_t *payload, size_t payload_size,
                                   const uint8_t seed[WALLET_VAULT_SEED_SIZE],
                                   wallet_vault_confirm_fn confirm, int64_t lifetime_us);

bool wallet_vault_unlock_pin(const uint8_t *payload, size_t payload_size,
                            const wallet_vault_signer_ops_t *signer);

bool wallet_vault_session_ready(void);
bool wallet_vault_session_address(uint8_t address[WALLET_VAULT_EVM_ADDRESS_SIZE]);

/* Locks the active signer and clears the cached address/session state. */
void wallet_vault_lock(void);

#ifdef __cplusplus
}
#endif

#endif /* COMPANION_WALLET_VAULT_H */
