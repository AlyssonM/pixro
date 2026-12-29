#include "../components/agent_session/agent_session.h"
#include <assert.h>
#include <limits.h>
#include <stdio.h>
#include <string.h>

static bool charge(uint64_t amount, uint64_t nonce) {
    return agent_session_charge(100, 84532, "aave_supply", "USDC", amount, nonce, 200000, 50000000);
}

int main(void) {
    assert(!charge(1, 0));
    agent_session_arm(100);
    assert(!agent_session_charge(100, 1, "aave_supply", "USDC", 1, 0, 1, 1));
    assert(!agent_session_charge(100, 84532, "aave_supply", "WETH", 1, 0, 1, 1));
    assert(!agent_session_charge(100, 84532, "transfer", "USDC", 1, 0, 1, 1));
    assert(!agent_session_charge(100, 84532, "aave_approve", "USDC", 1, 0, UINT64_MAX, UINT64_MAX));
    assert(!charge(0, 0));
    assert(!charge(1000001, 0));
    assert(charge(1000000, 3));
    assert(!charge(1, 3));
    assert(!charge(1, 2));
    for (unsigned i=4; i<=7; i++) assert(charge(1000000, i));
    assert(!charge(1, 8));
    agent_session_arm(0);
    for (unsigned i=0; i<20; i++) assert(charge(1,i));
    assert(!charge(1,20));
    agent_session_arm(0);
    assert(agent_session_charge(1,84532,"aave_withdraw","USDC",1,0,100000,50000000000));
    assert(!charge(1,1));
    agent_session_arm(100);
    assert(!agent_session_charge(86400000100LL,84532,"aave_supply","USDC",1,0,1,1));
    assert(!charge(1,0));
    agent_session_arm(101);
    assert(!charge(1,0));
    agent_session_arm(100);
    agent_session_disarm();
    assert(!charge(1,0));

    agent_grant_config_t cfg;
    agent_session_default_config(&cfg);
    assert(agent_session_config_valid(&cfg));
    cfg.max_sigs = 501;
    assert(!agent_session_config_valid(&cfg));
    cfg.max_sigs = 500;
    assert(agent_session_config_valid(&cfg));
    agent_session_default_config(&cfg);
    cfg.duration_s = 604801;
    assert(!agent_session_config_valid(&cfg));
    cfg.duration_s = 604800;
    assert(agent_session_config_valid(&cfg));
    agent_session_default_config(&cfg);
    cfg.gas_wei = AGENT_MAX_GAS_WEI + 1;
    assert(!agent_session_config_valid(&cfg));
    agent_session_default_config(&cfg);
    cfg.usdc_op = AGENT_MAX_USDC_OP + 1;
    assert(!agent_session_config_valid(&cfg));
    agent_session_default_config(&cfg);
    cfg.usdc_total = AGENT_MAX_USDC_TOTAL + 1;
    assert(!agent_session_config_valid(&cfg));
    agent_session_default_config(&cfg);
    cfg.weth_op = AGENT_MAX_WETH_OP + 1;
    assert(!agent_session_config_valid(&cfg));
    agent_session_default_config(&cfg);
    cfg.ops |= 1u << 12;
    assert(!agent_session_config_valid(&cfg));
    agent_session_default_config(&cfg);
    cfg.ops = 0;
    assert(!agent_session_arm_config(100, &cfg));

    agent_session_default_config(&cfg);
    cfg.chains = AGENT_CHAIN_ETH;
    cfg.ops = AGENT_OP_UNI_SWAP;
    cfg.weth_op = UINT64_C(1000000000000000);
    cfg.weth_total = UINT64_C(5000000000000000);
    assert(agent_session_arm_config(100, &cfg));
    assert(agent_session_charge(100, 11155111, "uni_swap", "USDC", 1000000, 4, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "uni_swap", "USDC", 1, 4, 200000, 1000000));
    assert(agent_session_charge(100, 11155111, "uni_swap", "WETH", UINT64_C(1000000000000000), 5, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "uni_swap", "WETH", UINT64_C(1000000000000001), 6, 200000, 1000000));
    assert(!agent_session_charge(100, 84532, "uni_swap", "USDC", 1, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "aave_borrow", "LINK", 1, 7, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "native_transfer", "USDC", 1, 7, 21000, 1000000));
    assert(!agent_session_charge(100, 11155111, "erc20_transfer", "USDC", 1, 7, 200000, 1000000));

    agent_session_default_config(&cfg);
    cfg.chains = AGENT_CHAIN_BASE | AGENT_CHAIN_ETH;
    cfg.ops = AGENT_OP_AAVE_SUPPLY | AGENT_OP_UNI_SWAP | AGENT_OP_AAVE_REPAY;
    cfg.weth_op = UINT64_C(1000000000000000);
    cfg.weth_total = UINT64_C(2000000000000000);
    assert(agent_session_arm_config(100, &cfg));
    assert(agent_session_charge(100, 84532, "aave_supply", "USDC", 1000000, 9, 200000, 1000000));
    assert(agent_session_charge(100, 11155111, "uni_swap", "USDC", 1000000, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 84532, "aave_supply", "USDC", 1, 9, 200000, 1000000));
    assert(agent_session_charge(100, 84532, "aave_supply", "USDC", 1, 10, 200000, 1000000));
    assert(agent_session_charge(100, 84532, "aave_repay", "LINK", UINT64_C(1000000000000000000), 11, 200000, 1000000));
    assert(!agent_session_charge(100, 84532, "aave_repay", "LINK", UINT64_C(10000000000000000001), 12, 200000, 1000000));
    assert(!agent_session_charge(100, 84532, "aave_borrow", "LINK", 1, 13, 200000, 1000000));
    assert(!agent_session_charge(100, 84532, "aave_approve", "LINK", 1, 13, 200000, 1000000));

    agent_session_default_config(&cfg);
    cfg.chains = AGENT_CHAIN_ETH;
    cfg.ops = AGENT_OP_UNI_MINT | AGENT_OP_UNI_INCREASE | AGENT_OP_UNI_DECREASE | AGENT_OP_UNI_COLLECT;
    cfg.usdc_op = 2000000;
    cfg.usdc_total = 4000000;
    cfg.weth_op = UINT64_C(50000000000000);
    cfg.weth_total = UINT64_C(100000000000000);
    assert(agent_session_arm_config(100, &cfg));
    assert(!agent_session_charge_pair(100, 11155111, "uni_mint", 2000000, UINT64_C(50000000000001), 1, 200000, 1000000));
    assert(agent_session_charge_pair(100, 11155111, "uni_mint", 2000000, UINT64_C(50000000000000), 1, 200000, 1000000));
    assert(!agent_session_charge_pair(100, 11155111, "uni_increase", 2000001, 1, 2, 200000, 1000000));
    assert(!agent_session_charge_pair(100, 11155111, "uni_increase", 1, UINT64_C(50000000000001), 2, 200000, 1000000));
    assert(agent_session_charge_pair(100, 11155111, "uni_increase", 2000000, UINT64_C(50000000000000), 2, 200000, 1000000));
    assert(!agent_session_charge_pair(100, 11155111, "uni_mint", 1, 1, 3, 200000, 1000000));
    assert(agent_session_charge(100, 11155111, "uni_decrease", "USDC", 0, 3, 200000, 1000000));
    assert(agent_session_charge(100, 11155111, "uni_collect", "USDC", 0, 4, 200000, 1000000));
    assert(!agent_session_charge(100, 84532, "uni_collect", "USDC", 0, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "uni_mint", "USDC", 1, 5, 200000, 1000000));
    assert(!agent_session_charge_pair(100, 11155111, "uni_swap", 1, 1, 5, 200000, 1000000));

    agent_session_default_config(&cfg);
    cfg.duration_s = AGENT_MAX_DURATION_S;
    cfg.max_sigs = AGENT_MAX_SIGNATURES;
    cfg.gas_wei = AGENT_MAX_GAS_WEI;
    cfg.usdc_op = AGENT_MAX_USDC_OP;
    cfg.usdc_total = AGENT_MAX_USDC_TOTAL;
    cfg.weth_op = AGENT_MAX_WETH_OP;
    cfg.weth_total = AGENT_MAX_WETH_TOTAL;
    assert(agent_session_config_valid(&cfg));
    assert(agent_session_high_limits(&cfg));
    cfg.gas_wei = AGENT_MAX_GAS_WEI + 1;
    assert(!agent_session_config_valid(&cfg));
    cfg.gas_wei = AGENT_MAX_GAS_WEI;
    cfg.weth_total = AGENT_MAX_WETH_TOTAL + 1;
    assert(!agent_session_config_valid(&cfg));
    agent_session_default_config(&cfg);
    assert(!agent_session_high_limits(&cfg));
    cfg.duration_s = AGENT_SAFE_DURATION_S + 1;
    assert(agent_session_high_limits(&cfg));
    agent_session_default_config(&cfg);
    cfg.max_sigs = AGENT_SAFE_SIGNATURES + 1;
    assert(agent_session_high_limits(&cfg));
    agent_session_default_config(&cfg);
    cfg.usdc_op = AGENT_SAFE_USDC_OP + 1;
    cfg.usdc_total = AGENT_MAX_USDC_TOTAL;
    assert(agent_session_high_limits(&cfg));

    agent_session_default_config(&cfg);
    cfg.chains = AGENT_CHAIN_BASE;
    cfg.ops = AGENT_OP_AAVE_SUPPLY;
    cfg.usdc_op = AGENT_MAX_USDC_OP;
    cfg.usdc_total = AGENT_MAX_USDC_TOTAL;
    cfg.max_sigs = 5;
    assert(agent_session_arm_config(100, &cfg));
    assert(agent_session_charge(100, 84532, "aave_supply", "USDC", AGENT_MAX_USDC_OP, 1, 200000, 1000000));
    assert(agent_session_charge(100, 84532, "aave_supply", "USDC", AGENT_MAX_USDC_OP, 2, 200000, 1000000));
    assert(agent_session_charge(100, 84532, "aave_supply", "USDC", AGENT_MAX_USDC_OP, 3, 200000, 1000000));
    assert(agent_session_charge(100, 84532, "aave_supply", "USDC", AGENT_MAX_USDC_OP, 4, 200000, 1000000));
    assert(agent_session_charge(100, 84532, "aave_supply", "USDC", AGENT_MAX_USDC_OP, 5, 200000, 1000000));
    assert(!agent_session_charge(100, 84532, "aave_supply", "USDC", 1, 6, 200000, 1000000));
    assert(!agent_session_charge(100, 84532, "aave_supply", "USDC", UINT64_MAX, 6, 200000, 1000000));

    agent_session_default_config(&cfg);
    cfg.chains = AGENT_CHAIN_BASE;
    cfg.ops = AGENT_OP_AAVE_REPAY;
    assert(agent_session_arm_config(100, &cfg));
    assert(agent_session_charge(100, 84532, "aave_repay", "LINK", UINT64_C(10000000000000000000), 1, 200000, 1000000));
    assert(!agent_session_charge(100, 84532, "aave_repay", "LINK", UINT64_C(10000000000000000001), 2, 200000, 1000000));

    agent_session_default_config(&cfg);
    cfg.chains = AGENT_CHAIN_ETH;
    cfg.ops = AGENT_OP_WETH_WRAP | AGENT_OP_WETH_UNWRAP;
    cfg.weth_op = UINT64_C(1000000000000000);
    cfg.weth_total = UINT64_C(1500000000000000);
    assert(agent_session_arm_config(100, &cfg));
    assert(agent_session_charge(100, 11155111, "weth_wrap", "WETH", UINT64_C(1000000000000000), 1, 100000, 1000000));
    assert(!agent_session_charge(100, 11155111, "weth_wrap", "USDC", 1, 2, 100000, 1000000));
    assert(!agent_session_charge(100, 84532, "weth_wrap", "WETH", 1, 2, 100000, 1000000));
    assert(!agent_session_charge(100, 11155111, "weth_unwrap", "WETH", UINT64_C(600000000000000), 2, 100000, 1000000));
    assert(agent_session_charge(100, 11155111, "weth_unwrap", "WETH", UINT64_C(500000000000000), 2, 100000, 1000000));
    assert(!agent_session_charge(100, 11155111, "weth_unwrap", "WETH", 1, 3, 100000, 1000000));
    assert(!agent_session_charge(100, 11155111, "personal_sign", "WETH", 1, 4, 100000, 1000000));
    assert(!agent_session_charge(100, 11155111, "sign_typed_data", "WETH", 1, 4, 100000, 1000000));

    /* uni_approve: Ethereum Sepolia only, USDC or WETH, same per-op/cumulative budgets as aave_approve. */
    agent_session_default_config(&cfg);
    cfg.chains = AGENT_CHAIN_BASE | AGENT_CHAIN_ETH;
    cfg.ops = AGENT_OP_UNI_APPROVE | AGENT_OP_AAVE_APPROVE;
    cfg.weth_op = UINT64_C(1000000000000000);
    cfg.weth_total = UINT64_C(1500000000000000);
    assert(agent_session_config_valid(&cfg));
    assert(agent_session_arm_config(100, &cfg));
    assert(!agent_session_charge(100, 84532, "uni_approve", "USDC", 1, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "uni_approve", "LINK", 1, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "uni_approve", "USDC", 0, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "uni_approve", "USDC", 1000001, 1, 200000, 1000000));
    assert(agent_session_charge(100, 11155111, "uni_approve", "USDC", 1000000, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "uni_approve", "USDC", 1, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "uni_approve", "WETH", UINT64_C(1000000000000001), 2, 200000, 1000000));
    assert(agent_session_charge(100, 11155111, "uni_approve", "WETH", UINT64_C(1000000000000000), 2, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "uni_approve", "WETH", UINT64_C(500000000000001), 3, 200000, 1000000));
    assert(agent_session_charge(100, 11155111, "uni_approve", "WETH", UINT64_C(500000000000000), 3, 200000, 1000000));
    assert(agent_session_charge(100, 84532, "aave_approve", "USDC", 1000000, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "aave_approve", "USDC", 1, 4, 200000, 1000000));

    /* uni_approve not armed: rejected even if aave_approve is armed. */
    agent_session_default_config(&cfg);
    cfg.chains = AGENT_CHAIN_ETH;
    cfg.ops = AGENT_OP_AAVE_APPROVE | AGENT_OP_UNI_SWAP;
    cfg.weth_op = UINT64_C(1000000000000000);
    cfg.weth_total = UINT64_C(5000000000000000);
    assert(agent_session_arm_config(100, &cfg));
    assert(!agent_session_charge(100, 11155111, "uni_approve", "USDC", 1, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 11155111, "uni_approve", "WETH", 1, 1, 200000, 1000000));

    /* Mainnet explicit arming isolation: arming testnets must NEVER authorize any mainnet. */
    agent_session_default_config(&cfg);
    cfg.chains = AGENT_CHAIN_BASE | AGENT_CHAIN_ETH;
    cfg.ops = AGENT_OP_ALLOWED;
    assert(!agent_session_has_mainnet(&cfg));
    assert(agent_session_arm_config(100, &cfg));
    assert(!agent_session_charge(100, 8453, "aave_supply", "USDC", 1, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 42161, "aave_supply", "USDC", 1, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 56, "aave_supply", "USDC", 1, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 137, "aave_supply", "USDC", 1, 1, 200000, 1000000));

    /* Explicit mainnet arming: independent nonces per chain + BSC 18-dec USD ceil normalization. */
    assert(agent_session_is_mainnet_chain(8453));
    assert(agent_session_is_mainnet_chain(42161));
    assert(agent_session_is_mainnet_chain(56));
    assert(agent_session_is_mainnet_chain(137));
    assert(!agent_session_is_mainnet_chain(84532));
    assert(!agent_session_is_mainnet_chain(11155111));
    agent_session_default_config(&cfg);
    cfg.chains = AGENT_CHAIN_BASE_MAINNET | AGENT_CHAIN_ARBITRUM | AGENT_CHAIN_BSC | AGENT_CHAIN_POLYGON;
    cfg.ops = AGENT_OP_AAVE_APPROVE | AGENT_OP_AAVE_SUPPLY | AGENT_OP_AAVE_WITHDRAW;
    cfg.usdc_op = UINT64_C(1000000);
    cfg.usdc_total = UINT64_C(4000000);
    assert(agent_session_has_mainnet(&cfg));
    assert(agent_session_arm_config(100, &cfg));
    assert(agent_session_charge(100, 8453, "aave_supply", "USDC", 1000000, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 8453, "aave_supply", "USDC", 1, 1, 200000, 1000000));
    assert(agent_session_charge(100, 42161, "aave_supply", "USDC", 1000000, 1, 200000, 1000000));
    assert(agent_session_charge(100, 137, "aave_withdraw", "USDC", 1000000, 1, 200000, 1000000));
    /* BSC 18-dec: 1.0 USDT rounds to 1000000 micro-USD; > 10e18 rejected; testnets NOT armed. */
    assert(!agent_session_charge(100, 84532, "aave_supply", "USDC", 1, 1, 200000, 1000000));
    assert(!agent_session_charge(100, 56, "aave_supply", "USDT", UINT64_C(10000000000000000001), 1, 200000, 1000000));
    assert(!agent_session_charge(100, 56, "aave_supply", "USDT", UINT64_C(1000000000000000001), 1, 200000, 1000000));
    assert(agent_session_charge(100, 56, "aave_supply", "USDT", UINT64_C(1000000000000000000), 1, 200000, 1000000));
    assert(!agent_session_charge(100, 56, "aave_supply", "USDC", 1, 2, 200000, 1000000));
    /* Non-Aave ops stay rejected on mainnets. */
    assert(!agent_session_charge(100, 8453, "uni_swap", "USDC", 1, 2, 200000, 1000000));
    assert(!agent_session_charge(100, 8453, "aave_repay", "LINK", 1, 2, 200000, 1000000));

    agent_session_arm(100);
    assert(!agent_session_active(99));
    assert(agent_session_active(100));
    assert(!agent_session_active(100 + INT64_C(1000000)*AGENT_DEFAULT_DURATION_S));
    agent_session_disarm();
    assert(!agent_session_active(101));
    puts("Session policy tests passed.");
    return 0;
}
