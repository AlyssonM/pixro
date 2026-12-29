#include "evm1559.h"

#include <string.h>

#define UINT256_SIZE 32u
#define KECCAK256_RATE 136u

static const uint64_t keccak_round_constants[24] = {
    UINT64_C(0x0000000000000001), UINT64_C(0x0000000000008082),
    UINT64_C(0x800000000000808a), UINT64_C(0x8000000080008000),
    UINT64_C(0x000000000000808b), UINT64_C(0x0000000080000001),
    UINT64_C(0x8000000080008081), UINT64_C(0x8000000000008009),
    UINT64_C(0x000000000000008a), UINT64_C(0x0000000000000088),
    UINT64_C(0x0000000080008009), UINT64_C(0x000000008000000a),
    UINT64_C(0x000000008000808b), UINT64_C(0x800000000000008b),
    UINT64_C(0x8000000000008089), UINT64_C(0x8000000000008003),
    UINT64_C(0x8000000000008002), UINT64_C(0x8000000000000080),
    UINT64_C(0x000000000000800a), UINT64_C(0x800000008000000a),
    UINT64_C(0x8000000080008081), UINT64_C(0x8000000000008080),
    UINT64_C(0x0000000080000001), UINT64_C(0x8000000080008008)
};

static const unsigned keccak_rotation[24] = {
    1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14,
    27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44
};

static const unsigned keccak_permutation[24] = {
    10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4,
    15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1
};

static void keccak_permute(uint64_t state[25])
{
    unsigned round;
    for (round = 0; round < 24; ++round) {
        uint64_t column[5];
        uint64_t delta[5];
        uint64_t t;
        unsigned x;
        unsigned y;
        unsigned i;

        for (x = 0; x < 5; ++x) {
            column[x] = state[x] ^ state[x + 5] ^ state[x + 10]
                      ^ state[x + 15] ^ state[x + 20];
        }
        for (x = 0; x < 5; ++x) {
            delta[x] = column[(x + 4) % 5]
                     ^ ((column[(x + 1) % 5] << 1)
                        | (column[(x + 1) % 5] >> 63));
        }
        for (y = 0; y < 5; ++y) {
            for (x = 0; x < 5; ++x) {
                state[x + 5 * y] ^= delta[x];
            }
        }

        t = state[1];
        for (i = 0; i < 24; ++i) {
            const unsigned destination = keccak_permutation[i];
            const uint64_t next = state[destination];
            const unsigned shift = keccak_rotation[i];
            state[destination] = (t << shift) | (t >> (64 - shift));
            t = next;
        }

        for (y = 0; y < 5; ++y) {
            for (x = 0; x < 5; ++x) {
                column[x] = state[x + 5 * y];
            }
            for (x = 0; x < 5; ++x) {
                state[x + 5 * y] = column[x]
                    ^ ((~column[(x + 1) % 5]) & column[(x + 2) % 5]);
            }
        }

        state[0] ^= keccak_round_constants[round];
    }
}

static void keccak_xor_block(uint64_t state[25], const uint8_t block[KECCAK256_RATE])
{
    size_t i;
    for (i = 0; i < KECCAK256_RATE; ++i) {
        state[i / 8] ^= (uint64_t)block[i] << (8u * (unsigned)(i % 8));
    }
}

typedef struct {
    uint64_t state[25];
    uint8_t block[KECCAK256_RATE];
    size_t pos;
} keccak256_ctx_t;

static void keccak256_init(keccak256_ctx_t *ctx)
{
    memset(ctx, 0, sizeof(*ctx));
}

static void keccak256_update(keccak256_ctx_t *ctx, const uint8_t *data, size_t len)
{
    size_t offset = 0;
    while (offset < len) {
        size_t take = KECCAK256_RATE - ctx->pos;
        if (take > len - offset) {
            take = len - offset;
        }
        memcpy(ctx->block + ctx->pos, data + offset, take);
        ctx->pos += take;
        offset += take;
        if (ctx->pos == KECCAK256_RATE) {
            keccak_xor_block(ctx->state, ctx->block);
            keccak_permute(ctx->state);
            memset(ctx->block, 0, sizeof(ctx->block));
            ctx->pos = 0;
        }
    }
}

static void keccak256_final(keccak256_ctx_t *ctx, uint8_t digest[EVM1559_DIGEST_SIZE])
{
    size_t i;
    ctx->block[ctx->pos] ^= 0x01;
    ctx->block[KECCAK256_RATE - 1] ^= 0x80;
    keccak_xor_block(ctx->state, ctx->block);
    keccak_permute(ctx->state);
    for (i = 0; i < EVM1559_DIGEST_SIZE; ++i) {
        digest[i] = (uint8_t)(ctx->state[i / 8] >> (8u * (unsigned)(i % 8)));
    }
}

void evm1559_keccak256(const uint8_t *message, const size_t message_length,
                       uint8_t digest[EVM1559_DIGEST_SIZE])
{
    keccak256_ctx_t ctx;
    if (!digest || (!message && message_length != 0)) {
        return;
    }
    keccak256_init(&ctx);
    if (message_length != 0) {
        keccak256_update(&ctx, message, message_length);
    }
    keccak256_final(&ctx, digest);
}

bool evm_personal_sign_digest(const uint8_t *message, const size_t message_length,
                              uint8_t digest[EVM1559_DIGEST_SIZE])
{
    static const uint8_t prefix[] = "\x19""Ethereum Signed Message:\n";
    uint8_t len_buf[24];
    size_t len_pos = sizeof(len_buf);
    size_t v = message_length;
    keccak256_ctx_t ctx;

    if (!digest || (!message && message_length != 0) || message_length > EVM_PERSONAL_MSG_MAX) {
        return false;
    }
    if (v == 0) {
        len_buf[--len_pos] = '0';
    } else {
        while (v > 0) {
            len_buf[--len_pos] = (uint8_t)('0' + (v % 10));
            v /= 10;
        }
    }
    keccak256_init(&ctx);
    keccak256_update(&ctx, prefix, sizeof(prefix) - 1u);
    keccak256_update(&ctx, len_buf + len_pos, sizeof(len_buf) - len_pos);
    if (message_length != 0) {
        keccak256_update(&ctx, message, message_length);
    }
    keccak256_final(&ctx, digest);
    return true;
}

static bool append_type_field(char *buf, size_t cap, size_t *pos, const char *field)
{
    size_t len = strlen(field);
    bool comma = *pos > 13u; /* after "EIP712Domain(" */
    if (*pos + (comma ? 1u : 0u) + len + 1u >= cap) {
        return false;
    }
    if (comma) {
        buf[(*pos)++] = ',';
    }
    memcpy(buf + *pos, field, len);
    *pos += len;
    buf[*pos] = '\0';
    return true;
}

bool evm_eip712_domain_separator(const evm_eip712_domain_t *domain,
                                 uint8_t separator[EVM1559_DIGEST_SIZE])
{
    static const uint32_t allowed = EVM_EIP712_DOMAIN_NAME | EVM_EIP712_DOMAIN_VERSION
        | EVM_EIP712_DOMAIN_CHAIN_ID | EVM_EIP712_DOMAIN_VERIFYING | EVM_EIP712_DOMAIN_SALT;
    char type_str[128];
    size_t pos = 0;
    uint8_t hash[EVM1559_DIGEST_SIZE];
    uint8_t word[EVM1559_DIGEST_SIZE];
    keccak256_ctx_t ctx;

    if (!domain || !separator || !domain->flags || (domain->flags & ~allowed)) {
        return false;
    }
    if ((domain->flags & EVM_EIP712_DOMAIN_NAME) && !domain->name) return false;
    if ((domain->flags & EVM_EIP712_DOMAIN_VERSION) && !domain->version) return false;

    memcpy(type_str, "EIP712Domain(", 13u);
    pos = 13u;
    type_str[pos] = '\0';
    if ((domain->flags & EVM_EIP712_DOMAIN_NAME) && !append_type_field(type_str, sizeof(type_str), &pos, "string name")) return false;
    if ((domain->flags & EVM_EIP712_DOMAIN_VERSION) && !append_type_field(type_str, sizeof(type_str), &pos, "string version")) return false;
    if ((domain->flags & EVM_EIP712_DOMAIN_CHAIN_ID) && !append_type_field(type_str, sizeof(type_str), &pos, "uint256 chainId")) return false;
    if ((domain->flags & EVM_EIP712_DOMAIN_VERIFYING) && !append_type_field(type_str, sizeof(type_str), &pos, "address verifyingContract")) return false;
    if ((domain->flags & EVM_EIP712_DOMAIN_SALT) && !append_type_field(type_str, sizeof(type_str), &pos, "bytes32 salt")) return false;
    if (pos + 2u > sizeof(type_str)) return false;
    type_str[pos++] = ')';
    type_str[pos] = '\0';

    evm1559_keccak256((const uint8_t *)type_str, pos, hash);
    keccak256_init(&ctx);
    keccak256_update(&ctx, hash, sizeof(hash));

    if (domain->flags & EVM_EIP712_DOMAIN_NAME) {
        evm1559_keccak256((const uint8_t *)domain->name, strlen(domain->name), hash);
        keccak256_update(&ctx, hash, sizeof(hash));
    }
    if (domain->flags & EVM_EIP712_DOMAIN_VERSION) {
        evm1559_keccak256((const uint8_t *)domain->version, strlen(domain->version), hash);
        keccak256_update(&ctx, hash, sizeof(hash));
    }
    if (domain->flags & EVM_EIP712_DOMAIN_CHAIN_ID) {
        uint64_t v = domain->chain_id;
        unsigned i;
        memset(word, 0, sizeof(word));
        for (i = 0; i < 8; ++i) {
            word[31u - i] = (uint8_t)v;
            v >>= 8;
        }
        keccak256_update(&ctx, word, sizeof(word));
    }
    if (domain->flags & EVM_EIP712_DOMAIN_VERIFYING) {
        memset(word, 0, sizeof(word));
        memcpy(word + 12, domain->verifying_contract, EVM1559_ADDRESS_SIZE);
        keccak256_update(&ctx, word, sizeof(word));
    }
    if (domain->flags & EVM_EIP712_DOMAIN_SALT) {
        keccak256_update(&ctx, domain->salt, EVM1559_DIGEST_SIZE);
    }
    keccak256_final(&ctx, separator);
    return true;
}

bool evm_eip712_digest(const uint8_t domain_separator[EVM1559_DIGEST_SIZE],
                       const uint8_t struct_hash[EVM1559_DIGEST_SIZE],
                       uint8_t digest[EVM1559_DIGEST_SIZE])
{
    static const uint8_t prefix[2] = { 0x19, 0x01 };
    keccak256_ctx_t ctx;
    if (!domain_separator || !struct_hash || !digest) {
        return false;
    }
    keccak256_init(&ctx);
    keccak256_update(&ctx, prefix, sizeof(prefix));
    keccak256_update(&ctx, domain_separator, EVM1559_DIGEST_SIZE);
    keccak256_update(&ctx, struct_hash, EVM1559_DIGEST_SIZE);
    keccak256_final(&ctx, digest);
    return true;
}

static evm1559_status_t parse_uint256(const char *decimal, uint8_t output[UINT256_SIZE],
                                      const bool must_be_positive)
{
    size_t length = 0;
    size_t i;
    bool nonzero = false;

    if (!decimal || !output) {
        return EVM1559_INVALID_ARGUMENT;
    }
    while (decimal[length] != '\0' && length <= 78) {
        ++length;
    }
    if (length == 0) {
        return EVM1559_INVALID_DECIMAL;
    }
    if (length > 78) {
        return EVM1559_UINT256_OVERFLOW;
    }
    if (length > 1 && decimal[0] == '0') {
        return EVM1559_INVALID_DECIMAL;
    }

    memset(output, 0, UINT256_SIZE);
    for (i = 0; i < length; ++i) {
        unsigned digit;
        unsigned carry;
        size_t j;
        if (decimal[i] < '0' || decimal[i] > '9') {
            return EVM1559_INVALID_DECIMAL;
        }
        digit = (unsigned)(decimal[i] - '0');
        nonzero = nonzero || digit != 0;
        carry = digit;
        for (j = UINT256_SIZE; j > 0; --j) {
            const unsigned value = (unsigned)output[j - 1] * 10u + carry;
            output[j - 1] = (uint8_t)value;
            carry = value >> 8;
        }
        if (carry != 0) {
            return EVM1559_UINT256_OVERFLOW;
        }
    }
    if (must_be_positive && !nonzero) {
        return EVM1559_INVALID_TRANSACTION;
    }
    return EVM1559_OK;
}

static int compare_uint256(const uint8_t left[UINT256_SIZE],
                           const uint8_t right[UINT256_SIZE])
{
    return memcmp(left, right, UINT256_SIZE);
}

static size_t rlp_length_prefix(uint8_t short_base, uint8_t long_base,
                                size_t payload_length, uint8_t encoded_length[sizeof(size_t)])
{
    size_t count = 0;
    size_t value;
    if (payload_length <= 55) {
        return 0;
    }
    value = payload_length;
    while (value != 0) {
        encoded_length[sizeof(size_t) - 1 - count] = (uint8_t)value;
        value >>= 8;
        ++count;
    }
    (void)short_base;
    (void)long_base;
    return count;
}

static evm1559_status_t rlp_encode_bytes(const uint8_t *bytes, size_t length,
                                         uint8_t *output, size_t capacity, size_t *written)
{
    uint8_t length_bytes[sizeof(size_t)] = { 0 };
    size_t length_of_length;
    size_t prefix_length;
    size_t i;

    if (!output || !written || (!bytes && length != 0)) {
        return EVM1559_INVALID_ARGUMENT;
    }
    if (length == 1 && bytes[0] < 0x80) {
        if (capacity < 1) {
            return EVM1559_BUFFER_TOO_SMALL;
        }
        output[0] = bytes[0];
        *written = 1;
        return EVM1559_OK;
    }
    if (length <= 55) {
        prefix_length = 1;
        if (capacity < prefix_length + length) {
            return EVM1559_BUFFER_TOO_SMALL;
        }
        output[0] = (uint8_t)(0x80u + length);
    } else {
        length_of_length = rlp_length_prefix(0x80, 0xb7, length, length_bytes);
        prefix_length = 1 + length_of_length;
        if (capacity < prefix_length + length) {
            return EVM1559_BUFFER_TOO_SMALL;
        }
        output[0] = (uint8_t)(0xb7u + length_of_length);
        for (i = 0; i < length_of_length; ++i) {
            output[1 + i] = length_bytes[sizeof(size_t) - length_of_length + i];
        }
    }
    if (length != 0) {
        memcpy(output + prefix_length, bytes, length);
    }
    *written = prefix_length + length;
    return EVM1559_OK;
}

static evm1559_status_t encode_integer_field(const uint8_t integer[UINT256_SIZE],
                                             uint8_t output[EVM1559_MAX_ENCODED_FIELD_SIZE],
                                             size_t *written)
{
    size_t offset = 0;
    while (offset < UINT256_SIZE && integer[offset] == 0) {
        ++offset;
    }
    return rlp_encode_bytes(integer + offset, UINT256_SIZE - offset, output,
                            EVM1559_MAX_ENCODED_FIELD_SIZE, written);
}

static evm1559_status_t encode_fixed_field(const uint8_t *bytes, size_t length,
                                           uint8_t output[EVM1559_MAX_ENCODED_FIELD_SIZE],
                                           size_t *written)
{
    return rlp_encode_bytes(bytes, length, output, EVM1559_MAX_ENCODED_FIELD_SIZE, written);
}

static evm1559_status_t encode_rlp_list(const uint8_t *const *fields,
                                        const size_t *field_lengths, size_t field_count,
                                        uint8_t *output, size_t capacity, size_t *written)
{
    uint8_t length_bytes[sizeof(size_t)] = { 0 };
    size_t payload_length = 0;
    size_t length_of_length;
    size_t prefix_length;
    size_t offset;
    size_t i;

    if (!fields || !field_lengths || !output || !written) {
        return EVM1559_INVALID_ARGUMENT;
    }
    for (i = 0; i < field_count; ++i) {
        if (!fields[i] || field_lengths[i] == 0 || payload_length > SIZE_MAX - field_lengths[i]) {
            return EVM1559_INVALID_ARGUMENT;
        }
        payload_length += field_lengths[i];
    }
    if (payload_length <= 55) {
        prefix_length = 1;
        if (capacity < prefix_length + payload_length) {
            return EVM1559_BUFFER_TOO_SMALL;
        }
        output[0] = (uint8_t)(0xc0u + payload_length);
    } else {
        length_of_length = rlp_length_prefix(0xc0, 0xf7, payload_length, length_bytes);
        prefix_length = 1 + length_of_length;
        if (capacity < prefix_length + payload_length) {
            return EVM1559_BUFFER_TOO_SMALL;
        }
        output[0] = (uint8_t)(0xf7u + length_of_length);
        for (i = 0; i < length_of_length; ++i) {
            output[1 + i] = length_bytes[sizeof(size_t) - length_of_length + i];
        }
    }
    offset = prefix_length;
    for (i = 0; i < field_count; ++i) {
        memcpy(output + offset, fields[i], field_lengths[i]);
        offset += field_lengths[i];
    }
    *written = offset;
    return EVM1559_OK;
}

static evm1559_status_t build_unsigned_list(const evm1559_prepared_t *prepared,
                                            uint8_t *output, size_t capacity,
                                            size_t *written)
{
    const uint8_t *fields[EVM1559_FIELD_COUNT];
    size_t i;
    if (!prepared || !output || !written) {
        return EVM1559_INVALID_ARGUMENT;
    }
    for (i = 0; i < EVM1559_FIELD_COUNT; ++i) {
        if (prepared->encoded_field_lengths[i] == 0
            || prepared->encoded_field_lengths[i] > EVM1559_MAX_ENCODED_FIELD_SIZE) {
            return EVM1559_INVALID_TRANSACTION;
        }
        fields[i] = i == 7 && prepared->encoded_calldata_length
            ? prepared->encoded_calldata : prepared->encoded_fields[i];
    }
    size_t lengths[EVM1559_FIELD_COUNT];
    memcpy(lengths, prepared->encoded_field_lengths, sizeof(lengths));
    if (prepared->encoded_calldata_length) {
        if (prepared->encoded_calldata_length > sizeof(prepared->encoded_calldata)) return EVM1559_INVALID_TRANSACTION;
        lengths[7] = prepared->encoded_calldata_length;
    }
    return encode_rlp_list(fields, lengths,
                           EVM1559_FIELD_COUNT, output, capacity, written);
}

static bool bytes_equal(const uint8_t *left, const uint8_t *right, size_t length)
{
    uint8_t difference = 0;
    size_t i;
    for (i = 0; i < length; ++i) {
        difference |= (uint8_t)(left[i] ^ right[i]);
    }
    return difference == 0;
}

static evm1559_status_t digest_prepared(const evm1559_prepared_t *prepared,
                                        uint8_t digest[EVM1559_DIGEST_SIZE])
{
    uint8_t typed_transaction[EVM1559_MAX_RAW_TX_SIZE];
    size_t list_length = 0;
    evm1559_status_t status;
    if (!prepared || !digest) {
        return EVM1559_INVALID_ARGUMENT;
    }
    status = build_unsigned_list(prepared, typed_transaction + 1,
                                 sizeof(typed_transaction) - 1, &list_length);
    if (status != EVM1559_OK) {
        return status;
    }
    typed_transaction[0] = 0x02;
    evm1559_keccak256(typed_transaction, list_length + 1, digest);
    return EVM1559_OK;
}

evm1559_status_t evm1559_prepare_erc20(const evm1559_transfer_t *transfer,
                                       evm1559_prepared_t *prepared)
{
    evm1559_prepared_t next;
    uint8_t chain_id[UINT256_SIZE];
    uint8_t nonce[UINT256_SIZE];
    uint8_t priority_fee[UINT256_SIZE];
    uint8_t max_fee[UINT256_SIZE];
    uint8_t gas_limit[UINT256_SIZE];
    uint8_t amount[UINT256_SIZE];
    uint8_t calldata[68];
    size_t i;
    evm1559_status_t status;

    if (!transfer || !prepared || !transfer->token_contract || !transfer->recipient) {
        return EVM1559_INVALID_ARGUMENT;
    }
    memset(&next, 0, sizeof(next));

    status = parse_uint256(transfer->chain_id, chain_id, true);
    if (status != EVM1559_OK) return status;
    status = parse_uint256(transfer->nonce, nonce, false);
    if (status != EVM1559_OK) return status;
    status = parse_uint256(transfer->max_priority_fee_per_gas, priority_fee, false);
    if (status != EVM1559_OK) return status;
    status = parse_uint256(transfer->max_fee_per_gas, max_fee, true);
    if (status != EVM1559_OK) return status;
    status = parse_uint256(transfer->gas_limit, gas_limit, true);
    if (status != EVM1559_OK) return status;
    status = parse_uint256(transfer->amount_atomic, amount, true);
    if (status != EVM1559_OK) return status;
    if (compare_uint256(max_fee, priority_fee) < 0) {
        return EVM1559_INVALID_TRANSACTION;
    }

    status = encode_integer_field(chain_id, next.encoded_fields[0], &next.encoded_field_lengths[0]);
    if (status != EVM1559_OK) return status;
    status = encode_integer_field(nonce, next.encoded_fields[1], &next.encoded_field_lengths[1]);
    if (status != EVM1559_OK) return status;
    status = encode_integer_field(priority_fee, next.encoded_fields[2], &next.encoded_field_lengths[2]);
    if (status != EVM1559_OK) return status;
    status = encode_integer_field(max_fee, next.encoded_fields[3], &next.encoded_field_lengths[3]);
    if (status != EVM1559_OK) return status;
    status = encode_integer_field(gas_limit, next.encoded_fields[4], &next.encoded_field_lengths[4]);
    if (status != EVM1559_OK) return status;
    status = encode_fixed_field(transfer->token_contract, EVM1559_ADDRESS_SIZE,
                                next.encoded_fields[5], &next.encoded_field_lengths[5]);
    if (status != EVM1559_OK) return status;
    status = encode_fixed_field(NULL, 0, next.encoded_fields[6], &next.encoded_field_lengths[6]);
    if (status != EVM1559_OK) return status;

    calldata[0] = 0xa9;
    calldata[1] = 0x05;
    calldata[2] = 0x9c;
    calldata[3] = 0xbb;
    memset(calldata + 4, 0, 12);
    memcpy(calldata + 16, transfer->recipient, EVM1559_ADDRESS_SIZE);
    memcpy(calldata + 36, amount, UINT256_SIZE);
    status = encode_fixed_field(calldata, sizeof(calldata),
                                next.encoded_fields[7], &next.encoded_field_lengths[7]);
    if (status != EVM1559_OK) return status;
    next.encoded_fields[8][0] = 0xc0;
    next.encoded_field_lengths[8] = 1;

    status = digest_prepared(&next, next.review_digest);
    if (status != EVM1559_OK) return status;
    for (i = 0; i < EVM1559_FIELD_COUNT; ++i) {
        if (next.encoded_field_lengths[i] > EVM1559_MAX_ENCODED_FIELD_SIZE) {
            return EVM1559_INVALID_TRANSACTION;
        }
    }
    *prepared = next;
    return EVM1559_OK;
}

evm1559_status_t evm1559_prepare_call(const evm1559_call_t *call,
                                      evm1559_prepared_t *prepared)
{
    evm1559_prepared_t next;
    uint8_t chain_id[UINT256_SIZE], nonce[UINT256_SIZE], priority_fee[UINT256_SIZE];
    uint8_t max_fee[UINT256_SIZE], gas_limit[UINT256_SIZE], value[UINT256_SIZE];
    evm1559_status_t status;
    if (!call || !prepared || !call->contract || !call->value_atomic ||
        (call->calldata_length && !call->calldata) ||
        call->calldata_length > EVM1559_MAX_CALLDATA_SIZE) {
        return EVM1559_INVALID_ARGUMENT;
    }
    memset(&next, 0, sizeof(next));
    status = parse_uint256(call->chain_id, chain_id, true);
    if (status != EVM1559_OK) return status;
    status = parse_uint256(call->nonce, nonce, false);
    if (status != EVM1559_OK) return status;
    status = parse_uint256(call->max_priority_fee_per_gas, priority_fee, false);
    if (status != EVM1559_OK) return status;
    status = parse_uint256(call->max_fee_per_gas, max_fee, true);
    if (status != EVM1559_OK) return status;
    status = parse_uint256(call->gas_limit, gas_limit, true);
    if (status != EVM1559_OK) return status;
    status = parse_uint256(call->value_atomic, value, false);
    if (status != EVM1559_OK) return status;
    if (compare_uint256(max_fee, priority_fee) < 0) return EVM1559_INVALID_TRANSACTION;

    status = encode_integer_field(chain_id, next.encoded_fields[0], &next.encoded_field_lengths[0]);
    if (status != EVM1559_OK) return status;
    status = encode_integer_field(nonce, next.encoded_fields[1], &next.encoded_field_lengths[1]);
    if (status != EVM1559_OK) return status;
    status = encode_integer_field(priority_fee, next.encoded_fields[2], &next.encoded_field_lengths[2]);
    if (status != EVM1559_OK) return status;
    status = encode_integer_field(max_fee, next.encoded_fields[3], &next.encoded_field_lengths[3]);
    if (status != EVM1559_OK) return status;
    status = encode_integer_field(gas_limit, next.encoded_fields[4], &next.encoded_field_lengths[4]);
    if (status != EVM1559_OK) return status;
    status = encode_fixed_field(call->contract, EVM1559_ADDRESS_SIZE,
                                next.encoded_fields[5], &next.encoded_field_lengths[5]);
    if (status != EVM1559_OK) return status;
    status = encode_integer_field(value, next.encoded_fields[6], &next.encoded_field_lengths[6]);
    if (status != EVM1559_OK) return status;
    if (call->calldata_length > EVM1559_MAX_ENCODED_FIELD_SIZE - 3u) {
        status = rlp_encode_bytes(call->calldata, call->calldata_length,
                                  next.encoded_calldata, sizeof(next.encoded_calldata),
                                  &next.encoded_calldata_length);
        next.encoded_field_lengths[7] = 1;
    } else {
        status = encode_fixed_field(call->calldata, call->calldata_length,
                                    next.encoded_fields[7], &next.encoded_field_lengths[7]);
    }
    if (status != EVM1559_OK) return status;
    next.encoded_fields[8][0] = 0xc0;
    next.encoded_field_lengths[8] = 1;
    status = digest_prepared(&next, next.review_digest);
    if (status != EVM1559_OK) return status;
    *prepared = next;
    return EVM1559_OK;
}

static const uint8_t secp256k1_order[UINT256_SIZE] = {
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xfe,
    0xba, 0xae, 0xdc, 0xe6, 0xaf, 0x48, 0xa0, 0x3b,
    0xbf, 0xd2, 0x5e, 0x8c, 0xd0, 0x36, 0x41, 0x41
};

static const uint8_t secp256k1_half_order[UINT256_SIZE] = {
    0x7f, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    0x5d, 0x57, 0x6e, 0x73, 0x57, 0xa4, 0x50, 0x1d,
    0xdf, 0xe9, 0x2f, 0x46, 0x68, 0x1b, 0x20, 0xa0
};

static bool scalar_is_zero(const uint8_t scalar[UINT256_SIZE])
{
    uint8_t combined = 0;
    size_t i;
    for (i = 0; i < UINT256_SIZE; ++i) {
        combined |= scalar[i];
    }
    return combined == 0;
}

static evm1559_status_t encode_signature_integer(const uint8_t scalar[UINT256_SIZE],
                                                uint8_t output[EVM1559_MAX_ENCODED_FIELD_SIZE],
                                                size_t *written)
{
    size_t offset = 0;
    while (offset < UINT256_SIZE && scalar[offset] == 0) {
        ++offset;
    }
    return rlp_encode_bytes(scalar + offset, UINT256_SIZE - offset, output,
                            EVM1559_MAX_ENCODED_FIELD_SIZE, written);
}

evm1559_status_t evm1559_sign_prepared(const evm1559_prepared_t *prepared,
                                       const uint8_t approved_digest[EVM1559_DIGEST_SIZE],
                                       const evm1559_crypto_backend_t *backend,
                                       uint8_t *raw_tx, size_t raw_tx_capacity,
                                       size_t *raw_tx_length)
{
    uint8_t computed_digest[EVM1559_DIGEST_SIZE];
    uint8_t r[UINT256_SIZE];
    uint8_t s[UINT256_SIZE];
    uint8_t parity;
    uint8_t encoded_parity[EVM1559_MAX_ENCODED_FIELD_SIZE];
    uint8_t encoded_r[EVM1559_MAX_ENCODED_FIELD_SIZE];
    uint8_t encoded_s[EVM1559_MAX_ENCODED_FIELD_SIZE];
    size_t parity_length = 0;
    size_t r_length = 0;
    size_t s_length = 0;
    const uint8_t *fields[EVM1559_FIELD_COUNT + 3];
    size_t field_lengths[EVM1559_FIELD_COUNT + 3];
    uint8_t list[EVM1559_MAX_RAW_TX_SIZE - 1];
    size_t list_length = 0;
    size_t i;
    evm1559_status_t status;

    if (!prepared || !approved_digest || !backend || !backend->sign_digest
        || !raw_tx || !raw_tx_length) {
        return EVM1559_INVALID_ARGUMENT;
    }
    *raw_tx_length = 0;
    status = digest_prepared(prepared, computed_digest);
    if (status != EVM1559_OK) return status;
    if (!bytes_equal(computed_digest, prepared->review_digest, EVM1559_DIGEST_SIZE)
        || !bytes_equal(computed_digest, approved_digest, EVM1559_DIGEST_SIZE)) {
        return EVM1559_INVALID_TRANSACTION;
    }

    if (!backend->sign_digest(backend->context, computed_digest, &parity, r, s)) {
        return EVM1559_CRYPTO_FAILURE;
    }
    if (parity > 1 || scalar_is_zero(r) || scalar_is_zero(s)
        || memcmp(r, secp256k1_order, UINT256_SIZE) >= 0
        || memcmp(s, secp256k1_order, UINT256_SIZE) >= 0
        || memcmp(s, secp256k1_half_order, UINT256_SIZE) > 0) {
        return EVM1559_INVALID_SIGNATURE;
    }

    for (i = 0; i < EVM1559_FIELD_COUNT; ++i) {
        fields[i] = i == 7 && prepared->encoded_calldata_length
            ? prepared->encoded_calldata : prepared->encoded_fields[i];
        field_lengths[i] = i == 7 && prepared->encoded_calldata_length
            ? prepared->encoded_calldata_length : prepared->encoded_field_lengths[i];
    }
    status = rlp_encode_bytes(&parity, parity == 0 ? 0 : 1,
                              encoded_parity, sizeof(encoded_parity), &parity_length);
    if (status != EVM1559_OK) return status;
    status = encode_signature_integer(r, encoded_r, &r_length);
    if (status != EVM1559_OK) return status;
    status = encode_signature_integer(s, encoded_s, &s_length);
    if (status != EVM1559_OK) return status;
    fields[EVM1559_FIELD_COUNT] = encoded_parity;
    field_lengths[EVM1559_FIELD_COUNT] = parity_length;
    fields[EVM1559_FIELD_COUNT + 1] = encoded_r;
    field_lengths[EVM1559_FIELD_COUNT + 1] = r_length;
    fields[EVM1559_FIELD_COUNT + 2] = encoded_s;
    field_lengths[EVM1559_FIELD_COUNT + 2] = s_length;

    status = encode_rlp_list(fields, field_lengths, EVM1559_FIELD_COUNT + 3,
                             list, sizeof(list), &list_length);
    if (status != EVM1559_OK) return status;
    if (raw_tx_capacity < list_length + 1) {
        return EVM1559_BUFFER_TOO_SMALL;
    }
    raw_tx[0] = 0x02;
    memcpy(raw_tx + 1, list, list_length);
    *raw_tx_length = list_length + 1;
    return EVM1559_OK;
}

evm1559_status_t evm1559_sign_digest_eth(const uint8_t digest[EVM1559_DIGEST_SIZE],
                                         const evm1559_crypto_backend_t *backend,
                                         uint8_t sig_out[65])
{
    uint8_t r[UINT256_SIZE];
    uint8_t s[UINT256_SIZE];
    uint8_t parity = 0;

    if (!digest || !backend || !backend->sign_digest || !sig_out) {
        return EVM1559_INVALID_ARGUMENT;
    }
    if (!backend->sign_digest(backend->context, digest, &parity, r, s)) {
        return EVM1559_CRYPTO_FAILURE;
    }
    if (parity > 1 || scalar_is_zero(r) || scalar_is_zero(s)
        || memcmp(r, secp256k1_order, UINT256_SIZE) >= 0
        || memcmp(s, secp256k1_order, UINT256_SIZE) >= 0
        || memcmp(s, secp256k1_half_order, UINT256_SIZE) > 0) {
        return EVM1559_INVALID_SIGNATURE;
    }
    memcpy(sig_out, r, 32);
    memcpy(sig_out + 32, s, 32);
    sig_out[64] = (uint8_t)(27u + parity);
    return EVM1559_OK;
}
