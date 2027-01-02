#ifndef AGENT_POLICY_H
#define AGENT_POLICY_H
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef enum {
    AP_NATIVE_TRANSFER, AP_ERC20_TRANSFER, AP_APPROVE, AP_AAVE_SUPPLY,
    AP_AAVE_WITHDRAW, AP_UNI_SWAP, AP_UNI_MINT, AP_UNI_INCREASE,
    AP_UNI_DECREASE, AP_UNI_COLLECT, AP_AAVE_BORROW, AP_AAVE_REPAY,
    AP_WETH_WRAP, AP_WETH_UNWRAP,
    AP_ACROSS_DEPOSIT, AP_ACROSS_DEPOSIT_NATIVE, AP_UNI_BURN
} ap_op_t;

typedef struct {
    ap_op_t op;
    uint64_t chain_id, nonce, gas_limit, max_fee_per_gas, max_priority_fee_per_gas;
    uint8_t token[20], token_out[20], recipient[20];
    uint64_t amount, amount2, min_amount, min_amount2, position_id, liquidity, deadline;
    uint64_t dest_chain_id, quote_timestamp;
    uint32_t fee;
    int32_t tick_lower, tick_upper;
} ap_request_t;

typedef struct {
    uint8_t to[20], data[512];
    size_t data_len;
    uint64_t value;
} ap_tx_t;

/* Build only typed, bounded calls on allowlisted testnets (84532, 11155111)
 * and mainnets (8453, 42161, 56, 137, 4663). Caller must show the resulting
 * transaction and all relevant fields on the trusted display (with MAINNET
 * warning on mainnets) and obtain physical approval unless an explicitly
 * armed autonomous session authorizes the chain and operation. */
bool ap_build(const ap_request_t *request, const uint8_t owner[20], uint64_t now, ap_tx_t *out);
#endif
