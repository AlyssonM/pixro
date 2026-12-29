#pragma once

#include <stdbool.h>
#include <stdint.h>

#define AGENT_CHAIN_BASE          (1u << 0) /* Base Sepolia (84532) */
#define AGENT_CHAIN_ETH           (1u << 1) /* Ethereum Sepolia (11155111) */
#define AGENT_CHAIN_BASE_MAINNET  (1u << 2) /* Base mainnet (8453) */
#define AGENT_CHAIN_ARBITRUM      (1u << 3) /* Arbitrum One (42161) */
#define AGENT_CHAIN_BSC           (1u << 4) /* BNB Smart Chain (56) */
#define AGENT_CHAIN_POLYGON       (1u << 5) /* Polygon PoS (137) */

#define AGENT_CHAIN_TESTNET_MASK  (AGENT_CHAIN_BASE | AGENT_CHAIN_ETH)
#define AGENT_CHAIN_MAINNET_MASK  (AGENT_CHAIN_BASE_MAINNET | AGENT_CHAIN_ARBITRUM | AGENT_CHAIN_BSC | AGENT_CHAIN_POLYGON)
#define AGENT_CHAIN_ALL_MASK      (AGENT_CHAIN_TESTNET_MASK | AGENT_CHAIN_MAINNET_MASK)

#define AGENT_OP_AAVE_APPROVE (1u << 0)
#define AGENT_OP_AAVE_SUPPLY (1u << 1)
#define AGENT_OP_AAVE_WITHDRAW (1u << 2)
#define AGENT_OP_AAVE_REPAY (1u << 3)
#define AGENT_OP_UNI_SWAP (1u << 4)
#define AGENT_OP_UNI_MINT (1u << 5)
#define AGENT_OP_UNI_INCREASE (1u << 6)
#define AGENT_OP_UNI_DECREASE (1u << 7)
#define AGENT_OP_UNI_COLLECT (1u << 8)
#define AGENT_OP_WETH_WRAP (1u << 9)
#define AGENT_OP_WETH_UNWRAP (1u << 10)
#define AGENT_OP_UNI_APPROVE (1u << 11)
#define AGENT_OP_ALLOWED (AGENT_OP_AAVE_APPROVE | AGENT_OP_AAVE_SUPPLY | AGENT_OP_AAVE_WITHDRAW | AGENT_OP_AAVE_REPAY | AGENT_OP_UNI_SWAP | AGENT_OP_UNI_MINT | AGENT_OP_UNI_INCREASE | AGENT_OP_UNI_DECREASE | AGENT_OP_UNI_COLLECT | AGENT_OP_WETH_WRAP | AGENT_OP_WETH_UNWRAP | AGENT_OP_UNI_APPROVE)

#define AGENT_DEFAULT_DURATION_S 86400u
#define AGENT_MAX_DURATION_S 604800u
#define AGENT_MAX_SIGNATURES 500u
#define AGENT_MAX_GAS_WEI UINT64_C(500000000000000000)
#define AGENT_MAX_USDC_OP UINT64_C(100000000000)
#define AGENT_MAX_USDC_TOTAL UINT64_C(500000000000)
#define AGENT_MAX_WETH_OP UINT64_C(5000000000000000000)
#define AGENT_MAX_WETH_TOTAL UINT64_C(10000000000000000000)

#define AGENT_SAFE_DURATION_S 86400u
#define AGENT_SAFE_SIGNATURES 50u
#define AGENT_SAFE_GAS_WEI UINT64_C(10000000000000000)
#define AGENT_SAFE_USDC_OP UINT64_C(100000000)
#define AGENT_SAFE_USDC_TOTAL UINT64_C(500000000)
#define AGENT_SAFE_WETH_OP UINT64_C(5000000000000000)
#define AGENT_SAFE_WETH_TOTAL UINT64_C(10000000000000000)

typedef struct {
    uint32_t chains;
    uint32_t ops;
    uint32_t duration_s;
    uint32_t max_sigs;
    uint64_t usdc_op;
    uint64_t usdc_total;
    uint64_t weth_op;
    uint64_t weth_total;
    uint64_t gas_wei;
} agent_grant_config_t;

/* Only the serialized wallet task may call these functions. RAM-only grants
 * die on reset. Explicitly disarm on vault lock and before changing account.
 * Arming testnets never arms any mainnet chain. */
void agent_session_default_config(agent_grant_config_t *config);
bool agent_session_config_valid(const agent_grant_config_t *config);
bool agent_session_high_limits(const agent_grant_config_t *config);
bool agent_session_has_mainnet(const agent_grant_config_t *config);
bool agent_session_is_mainnet_chain(uint64_t chain_id);
void agent_session_arm(int64_t now_us);
bool agent_session_arm_config(int64_t now_us, const agent_grant_config_t *config);
bool agent_session_active(int64_t now_us);
void agent_session_disarm(void);
bool agent_session_charge(int64_t now_us, uint64_t chain_id, const char *operation,
                          const char *asset, uint64_t amount, uint64_t nonce,
                          uint64_t gas_limit, uint64_t max_fee_per_gas);
bool agent_session_charge_pair(int64_t now_us, uint64_t chain_id, const char *operation,
                              uint64_t usdc_amount, uint64_t weth_amount, uint64_t nonce,
                              uint64_t gas_limit, uint64_t max_fee_per_gas);
