#include "agent_session.h"
#include <string.h>

#define DEFAULT_USDC_BUDGET UINT64_C(5000000)
#define DEFAULT_USDC_PER_CALL UINT64_C(1000000)
#define DEFAULT_FEE_BUDGET_WEI UINT64_C(5000000000000000)
#define MAX_LINK_REPAY UINT64_C(10000000000000000000)
#define MAX_USD_18 UINT64_C(10000000000000000000)
#define USD_18_TO_6_DIV UINT64_C(1000000000000)
#define CHAIN_SLOT_COUNT 6u

static struct {
    bool active;
    int64_t armed_us;
    agent_grant_config_t config;
    uint64_t remaining_usdc;
    uint64_t remaining_weth;
    uint64_t remaining_fees;
    unsigned used;
    bool seen[CHAIN_SLOT_COUNT];
    uint64_t last_nonce[CHAIN_SLOT_COUNT];
} grant;

static bool chain_slot(uint64_t chain_id, unsigned *idx, unsigned *bit)
{
    switch (chain_id) {
    case 84532:    *idx = 0; *bit = AGENT_CHAIN_BASE; return true;
    case 11155111: *idx = 1; *bit = AGENT_CHAIN_ETH; return true;
    case 8453:     *idx = 2; *bit = AGENT_CHAIN_BASE_MAINNET; return true;
    case 42161:    *idx = 3; *bit = AGENT_CHAIN_ARBITRUM; return true;
    case 56:       *idx = 4; *bit = AGENT_CHAIN_BSC; return true;
    case 137:      *idx = 5; *bit = AGENT_CHAIN_POLYGON; return true;
    default: return false;
    }
}

void agent_session_default_config(agent_grant_config_t *config)
{
    if (!config) return;
    memset(config, 0, sizeof(*config));
    config->chains = AGENT_CHAIN_BASE; /* testnet only by default */
    config->ops = AGENT_OP_AAVE_APPROVE | AGENT_OP_AAVE_SUPPLY | AGENT_OP_AAVE_WITHDRAW;
    config->duration_s = AGENT_DEFAULT_DURATION_S;
    config->max_sigs = 20;
    config->usdc_op = DEFAULT_USDC_PER_CALL;
    config->usdc_total = DEFAULT_USDC_BUDGET;
    config->gas_wei = DEFAULT_FEE_BUDGET_WEI;
}

bool agent_session_config_valid(const agent_grant_config_t *config)
{
    if (!config) return false;
    if (!config->chains || (config->chains & ~AGENT_CHAIN_ALL_MASK)) return false;
    if (!config->ops || (config->ops & ~AGENT_OP_ALLOWED)) return false;
    if (!config->duration_s || config->duration_s > AGENT_MAX_DURATION_S) return false;
    if (!config->max_sigs || config->max_sigs > AGENT_MAX_SIGNATURES) return false;
    if (!config->gas_wei || config->gas_wei > AGENT_MAX_GAS_WEI) return false;
    if (config->usdc_op > AGENT_MAX_USDC_OP || config->usdc_total > AGENT_MAX_USDC_TOTAL) return false;
    if (config->weth_op > AGENT_MAX_WETH_OP || config->weth_total > AGENT_MAX_WETH_TOTAL) return false;
    if (config->usdc_op > config->usdc_total || config->weth_op > config->weth_total) return false;
    return true;
}

bool agent_session_high_limits(const agent_grant_config_t *config)
{
    if (!config) return false;
    return config->duration_s > AGENT_SAFE_DURATION_S ||
           config->max_sigs > AGENT_SAFE_SIGNATURES ||
           config->gas_wei > AGENT_SAFE_GAS_WEI ||
           config->usdc_op > AGENT_SAFE_USDC_OP ||
           config->usdc_total > AGENT_SAFE_USDC_TOTAL ||
           config->weth_op > AGENT_SAFE_WETH_OP ||
           config->weth_total > AGENT_SAFE_WETH_TOTAL;
}

bool agent_session_has_mainnet(const agent_grant_config_t *config)
{
    return config && (config->chains & AGENT_CHAIN_MAINNET_MASK) != 0;
}

bool agent_session_is_mainnet_chain(uint64_t chain_id)
{
    return chain_id == 8453 || chain_id == 42161 || chain_id == 56 || chain_id == 137;
}

bool agent_session_active(int64_t now_us)
{
    return grant.active && now_us >= grant.armed_us &&
        (uint64_t)(now_us - grant.armed_us) < (uint64_t)grant.config.duration_s * UINT64_C(1000000);
}

void agent_session_disarm(void)
{
    memset(&grant, 0, sizeof(grant));
}

bool agent_session_arm_config(int64_t now_us, const agent_grant_config_t *config)
{
    agent_session_disarm();
    if (now_us < 0 || !agent_session_config_valid(config)) return false;
    grant.active = true;
    grant.armed_us = now_us;
    grant.config = *config;
    grant.remaining_usdc = config->usdc_total;
    grant.remaining_weth = config->weth_total;
    grant.remaining_fees = config->gas_wei;
    return true;
}

void agent_session_arm(int64_t now_us)
{
    agent_grant_config_t config;
    agent_session_default_config(&config);
    (void)agent_session_arm_config(now_us, &config);
}

static unsigned op_bit(const char *operation)
{
    if (!operation) return 0;
    if (!strcmp(operation, "aave_approve")) return AGENT_OP_AAVE_APPROVE;
    if (!strcmp(operation, "aave_supply")) return AGENT_OP_AAVE_SUPPLY;
    if (!strcmp(operation, "aave_withdraw")) return AGENT_OP_AAVE_WITHDRAW;
    if (!strcmp(operation, "aave_repay")) return AGENT_OP_AAVE_REPAY;
    if (!strcmp(operation, "uni_swap")) return AGENT_OP_UNI_SWAP;
    if (!strcmp(operation, "uni_mint")) return AGENT_OP_UNI_MINT;
    if (!strcmp(operation, "uni_increase")) return AGENT_OP_UNI_INCREASE;
    if (!strcmp(operation, "uni_decrease")) return AGENT_OP_UNI_DECREASE;
    if (!strcmp(operation, "uni_collect")) return AGENT_OP_UNI_COLLECT;
    if (!strcmp(operation, "weth_wrap")) return AGENT_OP_WETH_WRAP;
    if (!strcmp(operation, "weth_unwrap")) return AGENT_OP_WETH_UNWRAP;
    if (!strcmp(operation, "uni_approve")) return AGENT_OP_UNI_APPROVE;
    return 0;
}

static bool eth_only(unsigned bit)
{
    return bit == AGENT_OP_UNI_SWAP || bit == AGENT_OP_UNI_MINT || bit == AGENT_OP_UNI_INCREASE ||
           bit == AGENT_OP_UNI_DECREASE || bit == AGENT_OP_UNI_COLLECT ||
           bit == AGENT_OP_WETH_WRAP || bit == AGENT_OP_WETH_UNWRAP ||
           bit == AGENT_OP_UNI_APPROVE;
}

static bool aave_pool_chain(uint64_t chain_id)
{
    return chain_id == 84532 || chain_id == 8453 || chain_id == 42161 ||
           chain_id == 56 || chain_id == 137;
}

static bool charge_common(int64_t now_us, uint64_t chain_id, unsigned bit,
                          uint64_t nonce, uint64_t gas_limit, uint64_t max_fee_per_gas,
                          bool **seen_out, uint64_t **nonce_out)
{
    unsigned idx = 0, chain_bit = 0;
    uint64_t duration_us;

    if (!grant.active) return false;
    duration_us = (uint64_t)grant.config.duration_s * UINT64_C(1000000);
    if (now_us < grant.armed_us || (uint64_t)(now_us - grant.armed_us) >= duration_us) {
        agent_session_disarm();
        return false;
    }
    if (!bit || !(grant.config.ops & bit)) return false;
    if (!chain_slot(chain_id, &idx, &chain_bit)) return false;
    if (!(grant.config.chains & chain_bit)) return false;

    if (eth_only(bit)) {
        if (chain_id != 11155111) return false;
    } else if (bit == AGENT_OP_AAVE_REPAY) {
        if (chain_id != 84532) return false;
    } else if (!aave_pool_chain(chain_id)) {
        return false;
    }

    if (grant.seen[idx] && nonce <= grant.last_nonce[idx]) return false;
    if (grant.used >= grant.config.max_sigs) return false;
    if (!gas_limit || !max_fee_per_gas || max_fee_per_gas > grant.remaining_fees / gas_limit) return false;
    *seen_out = &grant.seen[idx];
    *nonce_out = &grant.last_nonce[idx];
    return true;
}

static void commit(bool *seen, uint64_t *last_nonce, uint64_t nonce, uint64_t gas_limit, uint64_t max_fee_per_gas)
{
    grant.remaining_fees -= gas_limit * max_fee_per_gas;
    *last_nonce = nonce;
    *seen = true;
    ++grant.used;
}

bool agent_session_charge(int64_t now_us, uint64_t chain_id, const char *operation,
                          const char *asset, uint64_t amount, uint64_t nonce,
                          uint64_t gas_limit, uint64_t max_fee_per_gas)
{
    unsigned bit = op_bit(operation);
    bool *seen = NULL;
    uint64_t *last_nonce = NULL;

    if (bit == AGENT_OP_UNI_MINT || bit == AGENT_OP_UNI_INCREASE) return false;
    if (!charge_common(now_us, chain_id, bit, nonce, gas_limit, max_fee_per_gas, &seen, &last_nonce)) return false;

    if (bit == AGENT_OP_UNI_DECREASE || bit == AGENT_OP_UNI_COLLECT) {
        commit(seen, last_nonce, nonce, gas_limit, max_fee_per_gas);
        return true;
    }

    if (!asset || !amount) return false;
    if (bit == AGENT_OP_AAVE_APPROVE || bit == AGENT_OP_AAVE_SUPPLY || bit == AGENT_OP_AAVE_WITHDRAW) {
        if (chain_id == 56) {
            if (strcmp(asset, "USDC") && strcmp(asset, "USDT")) return false;
            if (amount > MAX_USD_18) return false;
        } else if (strcmp(asset, "USDC")) {
            return false;
        }
    } else if (bit == AGENT_OP_AAVE_REPAY) {
        if (strcmp(asset, "LINK") || amount > MAX_LINK_REPAY) return false;
    } else if (bit == AGENT_OP_UNI_SWAP || bit == AGENT_OP_UNI_APPROVE) {
        if (strcmp(asset, "USDC") && strcmp(asset, "WETH")) return false;
    } else if (bit == AGENT_OP_WETH_WRAP || bit == AGENT_OP_WETH_UNWRAP) {
        if (strcmp(asset, "WETH")) return false;
    } else {
        return false;
    }

    if (bit != AGENT_OP_AAVE_REPAY) {
        if (!strcmp(asset, "USDC") || !strcmp(asset, "USDT")) {
            /* BSC USDC/USDT have 18 decimals; round UP to 6-decimal micro-USD so budget never undercharges. */
            uint64_t charge_usd = chain_id == 56
                ? ((amount - 1u) / USD_18_TO_6_DIV) + 1u
                : amount;
            if (charge_usd > grant.config.usdc_op || charge_usd > grant.remaining_usdc) return false;
            grant.remaining_usdc -= charge_usd;
        } else if (!strcmp(asset, "WETH")) {
            if (amount > grant.config.weth_op || amount > grant.remaining_weth) return false;
            grant.remaining_weth -= amount;
        } else {
            return false;
        }
    }
    commit(seen, last_nonce, nonce, gas_limit, max_fee_per_gas);
    return true;
}

bool agent_session_charge_pair(int64_t now_us, uint64_t chain_id, const char *operation,
                              uint64_t usdc_amount, uint64_t weth_amount, uint64_t nonce,
                              uint64_t gas_limit, uint64_t max_fee_per_gas)
{
    unsigned bit = op_bit(operation);
    bool *seen = NULL;
    uint64_t *last_nonce = NULL;

    if (bit != AGENT_OP_UNI_MINT && bit != AGENT_OP_UNI_INCREASE) return false;
    if (!usdc_amount || !weth_amount) return false;
    if (!charge_common(now_us, chain_id, bit, nonce, gas_limit, max_fee_per_gas, &seen, &last_nonce)) return false;
    if (usdc_amount > grant.config.usdc_op || usdc_amount > grant.remaining_usdc) return false;
    if (weth_amount > grant.config.weth_op || weth_amount > grant.remaining_weth) return false;
    grant.remaining_usdc -= usdc_amount;
    grant.remaining_weth -= weth_amount;
    commit(seen, last_nonce, nonce, gas_limit, max_fee_per_gas);
    return true;
}
