#ifndef COMPANION_WALLET_SESSION_SIGNER_H
#define COMPANION_WALLET_SESSION_SIGNER_H

#include "evm1559.h"
#include "wallet_vault.h"

/* Invoke vault and checkout operations from the same serialized wallet task. */
const wallet_vault_signer_ops_t *companion_wallet_signer_ops(void);
const evm1559_crypto_backend_t *companion_wallet_signer_backend(void);

#endif
