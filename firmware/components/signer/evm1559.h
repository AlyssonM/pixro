#ifndef COMPANION_EVM1559_H
#define COMPANION_EVM1559_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define EVM1559_ADDRESS_SIZE 20u
#define EVM1559_DIGEST_SIZE 32u
#define EVM1559_FIELD_COUNT 9u
#define EVM1559_MAX_ENCODED_FIELD_SIZE 72u
#define EVM1559_MAX_CALLDATA_SIZE 512u
#define EVM1559_MAX_RAW_TX_SIZE 800u

typedef enum {
    EVM1559_OK = 0,
    EVM1559_INVALID_ARGUMENT,
    EVM1559_INVALID_DECIMAL,
    EVM1559_UINT256_OVERFLOW,
    EVM1559_INVALID_TRANSACTION,
    EVM1559_BUFFER_TOO_SMALL,
    EVM1559_CRYPTO_FAILURE,
    EVM1559_INVALID_SIGNATURE
} evm1559_status_t;

/*
 * All integer fields are canonical decimal strings: "0" or a nonzero digit
 * followed by digits, with no sign, whitespace, or leading zeroes. The
 * addresses are the 20 raw bytes, not hex text.
 */
typedef struct {
    const char *chain_id;
    const char *nonce;
    const char *max_priority_fee_per_gas;
    const char *max_fee_per_gas;
    const char *gas_limit;
    const uint8_t *token_contract;
    const uint8_t *recipient;
    const char *amount_atomic;
} evm1559_transfer_t;

typedef struct {
    const char *chain_id;
    const char *nonce;
    const char *max_priority_fee_per_gas;
    const char *max_fee_per_gas;
    const char *gas_limit;
    const uint8_t *contract;
    const char *value_atomic;
    const uint8_t *calldata;
    size_t calldata_length;
} evm1559_call_t;

/*
 * A prepared object contains the canonical RLP fields and the review digest.
 * Treat it as immutable after preparation. Signing recomputes the digest and
 * also compares it with the independently retained approved_digest argument.
 */
typedef struct {
    uint8_t encoded_fields[EVM1559_FIELD_COUNT][EVM1559_MAX_ENCODED_FIELD_SIZE];
    size_t encoded_field_lengths[EVM1559_FIELD_COUNT];
    /* Long calldata is stored separately to keep integer fields small. */
    uint8_t encoded_calldata[EVM1559_MAX_CALLDATA_SIZE + 3u];
    size_t encoded_calldata_length;
    uint8_t review_digest[EVM1559_DIGEST_SIZE];
} evm1559_prepared_t;

/*
 * The backend owns key custody. sign_digest must sign the 32-byte digest with
 * the configured key and return Ethereum y-parity (0 or 1) and big-endian
 * 32-byte r/s scalars. It must return low-s signatures. Private key material
 * is never passed to this module.
 */
typedef bool (*evm1559_sign_digest_fn)(void *context,
                                       const uint8_t digest[EVM1559_DIGEST_SIZE],
                                       uint8_t *y_parity,
                                       uint8_t r[32],
                                       uint8_t s[32]);

typedef struct {
    void *context;
    evm1559_sign_digest_fn sign_digest;
} evm1559_crypto_backend_t;

/*
 * Prepare an EIP-1559 type-2 ERC-20 transfer. review_digest is Keccak-256 of
 * 0x02 || RLP([chainId, nonce, maxPriorityFeePerGas, maxFeePerGas, gasLimit,
 * tokenContract, 0, transfer calldata, []]).
 */
evm1559_status_t evm1559_prepare_erc20(const evm1559_transfer_t *transfer,
                                       evm1559_prepared_t *prepared);
evm1559_status_t evm1559_prepare_call(const evm1559_call_t *call,
                                      evm1559_prepared_t *prepared);

/*
 * Sign only after the caller's local approval gate succeeds. approved_digest
 * must be a separate copy of the digest consumed by that gate. The returned
 * bytes are the signed type-2 transaction, without a 0x prefix.
 */
evm1559_status_t evm1559_sign_prepared(const evm1559_prepared_t *prepared,
                                       const uint8_t approved_digest[EVM1559_DIGEST_SIZE],
                                       const evm1559_crypto_backend_t *backend,
                                       uint8_t *raw_tx,
                                       size_t raw_tx_capacity,
                                       size_t *raw_tx_length);

#define EVM_PERSONAL_MSG_MAX 1536u
#define EVM_EIP712_DOMAIN_NAME (1u << 0)
#define EVM_EIP712_DOMAIN_VERSION (1u << 1)
#define EVM_EIP712_DOMAIN_CHAIN_ID (1u << 2)
#define EVM_EIP712_DOMAIN_VERIFYING (1u << 3)
#define EVM_EIP712_DOMAIN_SALT (1u << 4)

typedef struct {
    uint32_t flags;
    const char *name;
    const char *version;
    uint64_t chain_id;
    uint8_t verifying_contract[EVM1559_ADDRESS_SIZE];
    uint8_t salt[EVM1559_DIGEST_SIZE];
} evm_eip712_domain_t;

/* Keccak-256 (Ethereum variant, legacy Keccak padding). */
void evm1559_keccak256(const uint8_t *message, size_t message_length,
                       uint8_t digest[EVM1559_DIGEST_SIZE]);

/* Compute EIP-191 personal_sign digest:
 * keccak256("\x19Ethereum Signed Message:\n" || decimal(len) || message). */
bool evm_personal_sign_digest(const uint8_t *message, size_t message_length,
                              uint8_t digest[EVM1559_DIGEST_SIZE]);

/* Compute standard EIP-712 domainSeparator from canonical domain fields. */
bool evm_eip712_domain_separator(const evm_eip712_domain_t *domain,
                                 uint8_t separator[EVM1559_DIGEST_SIZE]);

/* Compute EIP-712 digest: keccak256("\x19\x01" || domain_separator || struct_hash). */
bool evm_eip712_digest(const uint8_t domain_separator[EVM1559_DIGEST_SIZE],
                       const uint8_t struct_hash[EVM1559_DIGEST_SIZE],
                       uint8_t digest[EVM1559_DIGEST_SIZE]);

/* Sign a 32-byte digest into a 65-byte Ethereum signature (r || s || v),
 * enforcing low-S normalization and v in {27, 28}. */
evm1559_status_t evm1559_sign_digest_eth(const uint8_t digest[EVM1559_DIGEST_SIZE],
                                         const evm1559_crypto_backend_t *backend,
                                         uint8_t sig_out[65]);

#ifdef __cplusplus
}
#endif

#endif /* COMPANION_EVM1559_H */
