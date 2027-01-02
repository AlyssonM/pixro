#include "agent_policy.h"
#include <string.h>

#define BASE_SEPOLIA UINT64_C(84532)
#define ETH_SEPOLIA UINT64_C(11155111)
#define BASE_MAINNET UINT64_C(8453)
#define ARB_MAINNET UINT64_C(42161)
#define BSC_MAINNET UINT64_C(56)
#define POL_MAINNET UINT64_C(137)
#define ROBINHOOD_MAINNET UINT64_C(4663)

#define MAX_GAS UINT64_C(2500000)
#define MAX_FEE UINT64_C(30000000000)
#define MAX_TOTAL_FEE UINT64_C(5000000000000000)
#define MAX_NATIVE UINT64_C(2000000000000000)
#define MAX_ACROSS_NATIVE UINT64_C(20000000000000000)
#define MAX_ACROSS_USD UINT64_C(20000000)
#define MAX_USDC UINT64_C(100000000000)
#define MAX_USD_18 UINT64_C(10000000000000000000)
#define MAX_WETH UINT64_C(5000000000000000000)
#define MAX_LINK UINT64_C(10000000000000000000)
#define MAX_RH_USDG UINT64_C(20000000)
#define MAX_RH_LP_USDG UINT64_C(10000000)
#define MAX_RH_WETH UINT64_C(20000000000000000)
#define MAX_RH_STOCK UINT64_C(250000000000000000)

static const uint8_t aave[20] = {0x8b,0xab,0x6d,0x1b,0x75,0xf1,0x9e,0x9e,0xd9,0xfc,0xe8,0xb9,0xbd,0x33,0x88,0x44,0xff,0x79,0xae,0x27};
static const uint8_t aave_base_main[20] = {0xa2,0x38,0xdd,0x80,0xc2,0x59,0xa7,0x2e,0x81,0xd7,0xe4,0x66,0x4a,0x98,0x01,0x59,0x3f,0x98,0xd1,0xc5};
static const uint8_t aave_arb_pol[20] = {0x79,0x4a,0x61,0x35,0x8d,0x68,0x45,0x59,0x4f,0x94,0xdc,0x1d,0xb0,0x2a,0x25,0x2b,0x5b,0x48,0x14,0xad};
static const uint8_t aave_bsc[20] = {0x68,0x07,0xdc,0x92,0x38,0x06,0xfe,0x8f,0xd1,0x34,0x33,0x8e,0xab,0xca,0x50,0x99,0x79,0xa7,0xe0,0xcb};
static const uint8_t manager[20] = {0x12,0x38,0x53,0x60,0x71,0xe1,0xc6,0x77,0xa6,0x32,0x42,0x9e,0x36,0x55,0xc7,0x99,0xb2,0x2c,0xda,0x52};
static const uint8_t router[20] = {0x3b,0xfa,0x47,0x69,0xfb,0x09,0xee,0xfc,0x5a,0x80,0xd6,0xe8,0x7c,0x3b,0x9c,0x65,0x0f,0x7a,0xe4,0x8e};
static const uint8_t rh_router[20] = {0xca,0xf6,0x81,0xa6,0x6d,0x02,0x06,0x01,0x34,0x22,0x97,0x49,0x38,0x63,0xe7,0x8c,0x95,0x9e,0x5c,0xb2};
static const uint8_t rh_manager[20] = {0x73,0x99,0x1a,0x25,0xc8,0x18,0xbf,0x1f,0x11,0x28,0xde,0xaa,0xb1,0x49,0x2d,0x45,0x63,0x8d,0xe0,0xd3};
static const uint8_t arb_across[20] = {0xe3,0x5e,0x98,0x42,0xfc,0xea,0xca,0x96,0x57,0x0b,0x73,0x40,0x83,0xf4,0xa5,0x8e,0x8f,0x7c,0x5f,0x2a};
static const uint8_t arb_across_periphery[20] = {0x97,0xcc,0xdb,0xea,0x46,0x32,0x14,0x06,0x39,0xad,0x5e,0xa9,0xb9,0x44,0xaa,0x03,0x4e,0xb1,0x5f,0xd4};
static const uint8_t rh_across[20] = {0xd2,0x9c,0x85,0xf1,0x5d,0xf5,0x44,0xba,0x63,0x2c,0x9e,0x25,0x82,0x9f,0xd2,0x9d,0x76,0x7d,0x79,0x78};

static const uint8_t base_usdc[20] = {0xba,0x50,0xcd,0x2a,0x20,0xf6,0xda,0x35,0xd7,0x88,0x63,0x9e,0x58,0x1b,0xca,0x8d,0x0b,0x5d,0x4d,0x5f};
static const uint8_t eth_usdc[20] = {0x1c,0x7d,0x4b,0x19,0x6c,0xb0,0xc7,0xb0,0x1d,0x74,0x3f,0xbc,0x61,0x16,0xa9,0x02,0x37,0x9c,0x72,0x38};
static const uint8_t eth_weth[20] = {0xff,0xf9,0x97,0x67,0x82,0xd4,0x6c,0xc0,0x56,0x30,0xd1,0xf6,0xeb,0xab,0x18,0xb2,0x32,0x4d,0x6b,0x14};
static const uint8_t base_link[20] = {0x81,0x0d,0x46,0xf9,0xa9,0x02,0x7e,0x28,0xf9,0xb0,0x1f,0x75,0xe2,0xbd,0xde,0x83,0x9d,0xa6,0x11,0x15};
static const uint8_t base_main_usdc[20] = {0x83,0x35,0x89,0xfc,0xd6,0xed,0xb6,0xe0,0x8f,0x4c,0x7c,0x32,0xd4,0xf7,0x1b,0x54,0xbd,0xa0,0x29,0x13};
static const uint8_t arb_usdc[20] = {0xaf,0x88,0xd0,0x65,0xe7,0x7c,0x8c,0xc2,0x23,0x93,0x27,0xc5,0xed,0xb3,0xa4,0x32,0x26,0x8e,0x58,0x31};
static const uint8_t arb_weth[20] = {0x82,0xaf,0x49,0x44,0x7d,0x8a,0x07,0xe3,0xbd,0x95,0xbd,0x0d,0x56,0xf3,0x52,0x41,0x52,0x3f,0xba,0xb1};
static const uint8_t bsc_usdc[20] = {0x8a,0xc7,0x6a,0x51,0xcc,0x95,0x0d,0x98,0x22,0xd6,0x8b,0x83,0xfe,0x1a,0xd9,0x7b,0x32,0xcd,0x58,0x0d};
static const uint8_t bsc_usdt[20] = {0x55,0xd3,0x98,0x32,0x6f,0x99,0x05,0x9f,0xf7,0x75,0x48,0x52,0x46,0x99,0x90,0x27,0xb3,0x19,0x79,0x55};
static const uint8_t pol_usdc[20] = {0x3c,0x49,0x9c,0x54,0x2c,0xef,0x5e,0x38,0x11,0xe1,0x19,0x2c,0xe7,0x0d,0x8c,0xc0,0x3d,0x5c,0x33,0x59};

static const uint8_t rh_nvda[20] = {0xd0,0x60,0x1c,0xe1,0x57,0xdb,0x5b,0xdc,0x31,0x62,0xbb,0xac,0x2a,0x2c,0x8a,0xf5,0x32,0x0d,0x9e,0xec};
static const uint8_t rh_spy[20]  = {0x11,0x7c,0xc2,0x13,0x3c,0x37,0xb7,0x21,0xf4,0x9d,0xe2,0xa7,0xa7,0x48,0x33,0x23,0x2b,0x3b,0x4c,0x0c};
static const uint8_t rh_tsla[20] = {0x32,0x2f,0x09,0x29,0xc4,0x62,0x5e,0xd5,0xba,0xd8,0x73,0xc9,0x52,0x08,0xd5,0x4e,0x1c,0x00,0x3b,0x2d};
static const uint8_t rh_aapl[20] = {0xaf,0x3d,0x76,0xf1,0x83,0x4a,0x1d,0x42,0x57,0x80,0x94,0x3c,0x99,0xea,0x8a,0x60,0x8f,0x8a,0x93,0xf9};
static const uint8_t rh_uso[20]  = {0xa3,0x0f,0xa3,0x6d,0xb7,0x67,0xad,0x9e,0xd3,0xf7,0xa6,0x0f,0xc7,0x95,0x26,0xfb,0x4d,0x56,0xd3,0x44};
static const uint8_t rh_usdg[20] = {0x5f,0xc5,0x36,0x0d,0x04,0x00,0xa0,0xfd,0x4f,0x2a,0xf5,0x52,0xad,0xd0,0x42,0xd7,0x16,0xf1,0xd1,0x68};
static const uint8_t rh_weth[20] = {0x0b,0xd7,0xd3,0x08,0xf8,0xe1,0x63,0x9f,0xab,0x98,0x8d,0xf1,0x8a,0x80,0x11,0xf4,0x1e,0xac,0xad,0x73};

static bool supported_chain(uint64_t chain)
{
    return chain == BASE_SEPOLIA || chain == ETH_SEPOLIA ||
           chain == BASE_MAINNET || chain == ARB_MAINNET ||
           chain == BSC_MAINNET || chain == POL_MAINNET ||
           chain == ROBINHOOD_MAINNET;
}

static const uint8_t *aave_pool_for(uint64_t chain)
{
    switch (chain) {
    case BASE_SEPOLIA: return aave;
    case BASE_MAINNET: return aave_base_main;
    case ARB_MAINNET:
    case POL_MAINNET: return aave_arb_pol;
    case BSC_MAINNET: return aave_bsc;
    default: return NULL;
    }
}

static const uint8_t *uni_router_for(uint64_t chain)
{
    if (chain == ETH_SEPOLIA) return router;
    if (chain == ROBINHOOD_MAINNET) return rh_router;
    return NULL;
}

static const uint8_t *uni_manager_for(uint64_t chain)
{
    if (chain == ETH_SEPOLIA) return manager;
    if (chain == ROBINHOOD_MAINNET) return rh_manager;
    return NULL;
}

static const uint8_t *across_pool_for(uint64_t chain)
{
    if (chain == ARB_MAINNET) return arb_across;
    if (chain == ROBINHOOD_MAINNET) return rh_across;
    return NULL;
}

static bool aave_token_ok(uint64_t chain, const uint8_t a[20])
{
    if (chain == BASE_SEPOLIA) return !memcmp(a, base_usdc, 20);
    if (chain == BASE_MAINNET) return !memcmp(a, base_main_usdc, 20);
    if (chain == ARB_MAINNET) return !memcmp(a, arb_usdc, 20);
    if (chain == POL_MAINNET) return !memcmp(a, pol_usdc, 20);
    if (chain == BSC_MAINNET) return !memcmp(a, bsc_usdc, 20) || !memcmp(a, bsc_usdt, 20);
    return false;
}

static bool zero_address(const uint8_t a[20])
{
    static const uint8_t zero[20] = {0};
    return memcmp(a, zero, 20) == 0;
}

static bool rh_stock_token(const uint8_t a[20])
{
    return !memcmp(a, rh_nvda, 20) || !memcmp(a, rh_spy, 20) ||
           !memcmp(a, rh_tsla, 20) || !memcmp(a, rh_aapl, 20) ||
           !memcmp(a, rh_uso, 20);
}

static uint64_t token_cap(uint64_t chain, const uint8_t a[20])
{
    if (chain == BASE_SEPOLIA && !memcmp(a, base_usdc, 20)) return MAX_USDC;
    if (chain == ETH_SEPOLIA && !memcmp(a, eth_usdc, 20)) return MAX_USDC;
    if (chain == ETH_SEPOLIA && !memcmp(a, eth_weth, 20)) return MAX_WETH;
    if (chain == BASE_MAINNET && !memcmp(a, base_main_usdc, 20)) return MAX_USDC;
    if (chain == ARB_MAINNET && !memcmp(a, arb_usdc, 20)) return MAX_USDC;
    if (chain == POL_MAINNET && !memcmp(a, pol_usdc, 20)) return MAX_USDC;
    if (chain == BSC_MAINNET && (!memcmp(a, bsc_usdc, 20) || !memcmp(a, bsc_usdt, 20))) return MAX_USD_18;
    if (chain == ROBINHOOD_MAINNET) {
        if (!memcmp(a, rh_usdg, 20)) return MAX_RH_USDG;
        if (!memcmp(a, rh_weth, 20)) return MAX_RH_WETH;
        if (rh_stock_token(a)) return MAX_RH_STOCK;
    }
    return 0;
}

static bool amount_ok(uint64_t chain, const uint8_t token[20], uint64_t amount)
{
    uint64_t cap = token_cap(chain, token);
    return cap && amount && amount <= cap;
}

static void word_u64(uint8_t *p, uint64_t v)
{
    memset(p, 0, 32);
    for (unsigned i = 0; i < 8; ++i) { p[31 - i] = (uint8_t)v; v >>= 8; }
}

static void word_address(uint8_t *p, const uint8_t a[20])
{
    memset(p, 0, 12);
    memcpy(p + 12, a, 20);
}

static void word_tick(uint8_t *p, int32_t v)
{
    memset(p, v < 0 ? 0xff : 0, 32);
    p[29] = (uint8_t)((uint32_t)v >> 16);
    p[30] = (uint8_t)((uint32_t)v >> 8);
    p[31] = (uint8_t)v;
}

static void selector(uint8_t *p, uint32_t s)
{
    p[0] = (uint8_t)(s >> 24);
    p[1] = (uint8_t)(s >> 16);
    p[2] = (uint8_t)(s >> 8);
    p[3] = (uint8_t)s;
}

static int tick_spacing(uint32_t fee)
{
    switch (fee) {
    case 100: return 1;
    case 500: return 10;
    case 3000: return 60;
    case 10000: return 200;
    default: return 0;
    }
}

static bool pair_eq(const uint8_t a[20], const uint8_t b[20], const uint8_t x[20], const uint8_t y[20])
{
    return (!memcmp(a, x, 20) && !memcmp(b, y, 20)) ||
           (!memcmp(a, y, 20) && !memcmp(b, x, 20));
}

static bool rh_pool_ok(const uint8_t a[20], const uint8_t b[20], uint32_t fee)
{
    if (fee == 500) {
        return pair_eq(a, b, rh_nvda, rh_usdg) ||
               pair_eq(a, b, rh_aapl, rh_usdg) ||
               pair_eq(a, b, rh_spy,  rh_usdg) ||
               pair_eq(a, b, rh_spy,  rh_weth);
    }
    if (fee == 3000) {
        return pair_eq(a, b, rh_tsla, rh_usdg) ||
               pair_eq(a, b, rh_uso,  rh_usdg);
    }
    return false;
}

static bool pair_ok(const ap_request_t *r)
{
    if (r->chain_id == ETH_SEPOLIA) {
        return !memcmp(r->token, eth_usdc, 20) && !memcmp(r->token_out, eth_weth, 20) &&
            tick_spacing(r->fee) != 0;
    }
    if (r->chain_id == ROBINHOOD_MAINNET) {
        return memcmp(r->token, r->token_out, 20) < 0 &&
            tick_spacing(r->fee) != 0 &&
            rh_pool_ok(r->token, r->token_out, r->fee);
    }
    return false;
}

static bool fresh_window(uint64_t now, uint64_t deadline, uint64_t max_skew)
{
    return now >= UINT64_C(1700000000) && deadline > now && deadline - now <= max_skew;
}

static bool fresh(uint64_t now, uint64_t deadline)
{
    return fresh_window(now, deadline, 600);
}

static void call_token(ap_tx_t *t, const uint8_t token[20], uint32_t sig,
                       const uint8_t recipient[20], uint64_t amount)
{
    memcpy(t->to, token, 20);
    selector(t->data, sig);
    word_address(t->data + 4, recipient);
    word_u64(t->data + 36, amount);
    t->data_len = 68;
}

bool ap_build(const ap_request_t *r, const uint8_t owner[20], uint64_t now, ap_tx_t *out)
{
    if (!out) return false;
    memset(out, 0, sizeof(*out));
    if (!r || !owner || zero_address(owner) || !supported_chain(r->chain_id) ||
        r->nonce == UINT64_MAX || r->gas_limit < 21000 || r->gas_limit > MAX_GAS ||
        !r->max_fee_per_gas || r->max_fee_per_gas > MAX_FEE ||
        r->max_priority_fee_per_gas > r->max_fee_per_gas ||
        r->max_fee_per_gas > MAX_TOTAL_FEE / r->gas_limit) return false;

    ap_tx_t t = {0};
    switch (r->op) {
    case AP_NATIVE_TRANSFER:
        if (zero_address(r->recipient) || !r->amount || r->amount > MAX_NATIVE ||
            r->gas_limit != 21000) return false;
        memcpy(t.to, r->recipient, 20); t.value = r->amount;
        break;
    case AP_ERC20_TRANSFER:
        if (zero_address(r->recipient) || !amount_ok(r->chain_id, r->token, r->amount)) return false;
        call_token(&t, r->token, 0xa9059cbb, r->recipient, r->amount);
        break;
    case AP_APPROVE: {
        const uint8_t *spender = NULL;
        uint64_t cap = token_cap(r->chain_id, r->token);
        if (!cap && r->chain_id == BASE_SEPOLIA && !memcmp(r->token, base_link, 20)) cap = MAX_LINK;
        if (!cap || r->amount > cap) return false;
        if (r->fee == 1) {
            const uint8_t *pool = aave_pool_for(r->chain_id);
            if (pool && (aave_token_ok(r->chain_id, r->token) ||
                         (r->chain_id == BASE_SEPOLIA && !memcmp(r->token, base_link, 20)))) {
                spender = pool;
            }
        }
        if (r->fee == 2) spender = uni_manager_for(r->chain_id);
        if (r->fee == 3) spender = uni_router_for(r->chain_id);
        if (r->fee == 4) {
            const uint8_t *bridge = across_pool_for(r->chain_id);
            if (bridge && ((r->chain_id == ARB_MAINNET && !memcmp(r->token, arb_usdc, 20) && r->amount <= MAX_ACROSS_USD) ||
                           (r->chain_id == ROBINHOOD_MAINNET && !memcmp(r->token, rh_usdg, 20) && r->amount <= MAX_ACROSS_USD))) {
                spender = bridge;
            }
        }
        if (!spender) return false;
        call_token(&t, r->token, 0x095ea7b3, spender, r->amount);
        break;
    }
    case AP_AAVE_SUPPLY:
    case AP_AAVE_WITHDRAW: {
        const uint8_t *pool = aave_pool_for(r->chain_id);
        if (!pool || !aave_token_ok(r->chain_id, r->token) ||
            !amount_ok(r->chain_id, r->token, r->amount)) return false;
        memcpy(t.to, pool, 20);
        selector(t.data, r->op == AP_AAVE_SUPPLY ? 0x617ba037 : 0x69328dec);
        word_address(t.data + 4, r->token);
        word_u64(t.data + 36, r->amount);
        word_address(t.data + 68, owner);
        t.data_len = r->op == AP_AAVE_SUPPLY ? 132 : 100;
        /* supply's referral code remains zero */
        break;
    }
    case AP_AAVE_BORROW:
    case AP_AAVE_REPAY:
        if (r->chain_id != BASE_SEPOLIA || memcmp(r->token, base_link, 20) ||
            !r->amount || r->amount > MAX_LINK) return false;
        memcpy(t.to, aave, 20);
        if (r->op == AP_AAVE_BORROW) {
            selector(t.data, 0xa415bcad);
            word_address(t.data + 4, r->token);
            word_u64(t.data + 36, r->amount);
            word_u64(t.data + 68, 2); /* variable interest rate */
            word_address(t.data + 132, owner);
            t.data_len = 164;
        } else {
            selector(t.data, 0x573ade81);
            word_address(t.data + 4, r->token);
            word_u64(t.data + 36, r->amount);
            word_u64(t.data + 68, 2); /* variable interest rate */
            word_address(t.data + 100, owner);
            t.data_len = 132;
        }
        break;
    case AP_UNI_SWAP: {
        const uint8_t *swap_router = uni_router_for(r->chain_id);
        if (!swap_router || !tick_spacing(r->fee) ||
            !amount_ok(r->chain_id, r->token, r->amount) ||
            !amount_ok(r->chain_id, r->token_out, r->min_amount) ||
            !memcmp(r->token, r->token_out, 20)) return false;
        if (r->chain_id == ROBINHOOD_MAINNET) {
            if (!rh_pool_ok(r->token, r->token_out, r->fee) ||
                !fresh_window(now, r->deadline, 300)) return false;
        } else if (!fresh(now, r->deadline)) {
            return false;
        }
        memcpy(t.to, swap_router, 20);
        /* multicall(deadline, [exactInputSingle(...)]) */
        selector(t.data, 0x5ae401dc);
        word_u64(t.data + 4, r->deadline);
        word_u64(t.data + 36, 64);
        word_u64(t.data + 68, 1);
        word_u64(t.data + 100, 32);
        word_u64(t.data + 132, 228);
        selector(t.data + 164, 0x04e45aaf);
        word_address(t.data + 168, r->token);
        word_address(t.data + 200, r->token_out);
        word_u64(t.data + 232, r->fee);
        word_address(t.data + 264, owner);
        word_u64(t.data + 296, r->amount);
        word_u64(t.data + 328, r->min_amount);
        /* sqrtPriceLimitX96 is zero */
        t.data_len = 420;
        break;
    }
    case AP_UNI_MINT:
    case AP_UNI_INCREASE: {
        const uint8_t *mgr = uni_manager_for(r->chain_id);
        bool dl_ok = r->chain_id == ROBINHOOD_MAINNET ? fresh_window(now, r->deadline, 300) : fresh(now, r->deadline);
        if (!mgr || !pair_ok(r) || !dl_ok) return false;
        if (r->chain_id == ROBINHOOD_MAINNET) {
            if (!r->amount && !r->amount2) return false;
            if (r->amount) {
                if (!amount_ok(r->chain_id, r->token, r->amount) || !r->min_amount || r->min_amount > r->amount) return false;
                if (!memcmp(r->token, rh_usdg, 20) && r->amount > MAX_RH_LP_USDG) return false;
            } else if (r->min_amount) return false;
            if (r->amount2) {
                if (!amount_ok(r->chain_id, r->token_out, r->amount2) || !r->min_amount2 || r->min_amount2 > r->amount2) return false;
                if (!memcmp(r->token_out, rh_usdg, 20) && r->amount2 > MAX_RH_LP_USDG) return false;
            } else if (r->min_amount2) return false;
        } else {
            if (!amount_ok(r->chain_id, r->token, r->amount) ||
                !amount_ok(r->chain_id, r->token_out, r->amount2) ||
                !r->min_amount || !r->min_amount2 ||
                r->min_amount > r->amount || r->min_amount2 > r->amount2) return false;
        }
        memcpy(t.to, mgr, 20);
        if (r->op == AP_UNI_MINT) {
            int spacing = tick_spacing(r->fee);
            if (r->tick_lower < -887272 || r->tick_upper > 887272 ||
                r->tick_lower >= r->tick_upper || r->tick_lower % spacing ||
                r->tick_upper % spacing || r->position_id) return false;
            selector(t.data, 0x88316456);
            word_address(t.data + 4, r->token);
            word_address(t.data + 36, r->token_out);
            word_u64(t.data + 68, r->fee);
            word_tick(t.data + 100, r->tick_lower);
            word_tick(t.data + 132, r->tick_upper);
            word_u64(t.data + 164, r->amount);
            word_u64(t.data + 196, r->amount2);
            word_u64(t.data + 228, r->min_amount);
            word_u64(t.data + 260, r->min_amount2);
            word_address(t.data + 292, owner);
            word_u64(t.data + 324, r->deadline);
            t.data_len = 324 + 32;
        } else {
            if (!r->position_id) return false;
            selector(t.data, 0x219f5d17);
            word_u64(t.data + 4, r->position_id);
            word_u64(t.data + 36, r->amount);
            word_u64(t.data + 68, r->amount2);
            word_u64(t.data + 100, r->min_amount);
            word_u64(t.data + 132, r->min_amount2);
            word_u64(t.data + 164, r->deadline);
            t.data_len = 196;
        }
        break;
    }
    case AP_UNI_DECREASE: {
        const uint8_t *mgr = uni_manager_for(r->chain_id);
        bool dl_ok = r->chain_id == ROBINHOOD_MAINNET ? fresh_window(now, r->deadline, 300) : fresh(now, r->deadline);
        if (!mgr || !pair_ok(r) || !r->position_id || !r->liquidity ||
            !dl_ok || (!r->min_amount && !r->min_amount2) ||
            r->min_amount > token_cap(r->chain_id, r->token) ||
            r->min_amount2 > token_cap(r->chain_id, r->token_out)) return false;
        memcpy(t.to, mgr, 20);
        selector(t.data, 0x0c49ccbe);
        word_u64(t.data + 4, r->position_id);
        word_u64(t.data + 36, r->liquidity);
        word_u64(t.data + 68, r->min_amount);
        word_u64(t.data + 100, r->min_amount2);
        word_u64(t.data + 132, r->deadline);
        t.data_len = 164;
        break;
    }
    case AP_UNI_COLLECT: {
        const uint8_t *mgr = uni_manager_for(r->chain_id);
        bool dl_ok = r->chain_id == ROBINHOOD_MAINNET ? fresh_window(now, r->deadline, 300) : fresh(now, r->deadline);
        if (!mgr || !pair_ok(r) || !r->position_id || !dl_ok) return false;
        memcpy(t.to, mgr, 20);
        selector(t.data, 0xfc6f7865);
        word_u64(t.data + 4, r->position_id);
        word_address(t.data + 36, owner);
        memset(t.data + 84, 0xff, 16); /* uint128.max */
        memset(t.data + 116, 0xff, 16);
        t.data_len = 132;
        break;
    }
    case AP_UNI_BURN: {
        const uint8_t *mgr = uni_manager_for(r->chain_id);
        bool dl_ok = r->chain_id == ROBINHOOD_MAINNET ? fresh_window(now, r->deadline, 300) : fresh(now, r->deadline);
        if (!mgr || !pair_ok(r) || !r->position_id || !dl_ok) return false;
        memcpy(t.to, mgr, 20);
        selector(t.data, 0x42966c68); /* burn(uint256) */
        word_u64(t.data + 4, r->position_id);
        t.data_len = 36;
        break;
    }
    case AP_WETH_WRAP:
        if (r->chain_id != ETH_SEPOLIA || !r->amount || r->amount > MAX_WETH) return false;
        memcpy(t.to, eth_weth, 20);
        selector(t.data, 0xd0e30db0); /* deposit() */
        t.data_len = 4;
        t.value = r->amount;
        break;
    case AP_WETH_UNWRAP:
        if (r->chain_id != ETH_SEPOLIA || !r->amount || r->amount > MAX_WETH) return false;
        memcpy(t.to, eth_weth, 20);
        selector(t.data, 0x2e1a7d4d); /* withdraw(uint256) */
        word_u64(t.data + 4, r->amount);
        t.data_len = 36;
        break;
    case AP_ACROSS_DEPOSIT: {
        const uint8_t *pool = across_pool_for(r->chain_id);
        bool route_ok =
            (r->chain_id == ARB_MAINNET && r->dest_chain_id == ROBINHOOD_MAINNET &&
             !memcmp(r->token, arb_usdc, 20) && !memcmp(r->token_out, rh_usdg, 20)) ||
            (r->chain_id == ROBINHOOD_MAINNET && r->dest_chain_id == ARB_MAINNET &&
             !memcmp(r->token, rh_usdg, 20) && !memcmp(r->token_out, arb_usdc, 20));
        if (!pool || !route_ok || !r->amount || r->amount > MAX_ACROSS_USD ||
            !r->min_amount || r->min_amount > r->amount ||
            r->quote_timestamp == 0 || r->quote_timestamp > UINT32_MAX ||
            r->deadline == 0 || r->deadline > UINT32_MAX || r->deadline <= r->quote_timestamp ||
            now < UINT64_C(1700000000) || r->deadline <= now || r->deadline - now > 21600) return false;
        memcpy(t.to, pool, 20);
        /* deposit(bytes32,bytes32,bytes32,bytes32,uint256,uint256,uint256,bytes32,uint32,uint32,uint32,bytes) */
        selector(t.data, 0xad5425c6);
        word_address(t.data + 4,   owner);            /* depositor */
        word_address(t.data + 36,  owner);            /* recipient */
        word_address(t.data + 68,  r->token);         /* inputToken */
        word_address(t.data + 100, r->token_out);     /* outputToken */
        word_u64(t.data + 132, r->amount);            /* inputAmount */
        word_u64(t.data + 164, r->min_amount);        /* outputAmount */
        word_u64(t.data + 196, r->dest_chain_id);     /* destinationChainId */
        word_address(t.data + 228, r->recipient);     /* exclusiveRelayer (may be zero) */
        word_u64(t.data + 260, r->quote_timestamp);   /* quoteTimestamp */
        word_u64(t.data + 292, r->deadline);          /* fillDeadline */
        word_u64(t.data + 324, r->fee);               /* exclusivityParameter */
        word_u64(t.data + 356, 384);                  /* offset to empty bytes message */
        /* length word at 388..419 is zero */
        t.data_len = 420;
        break;
    }
    case AP_ACROSS_DEPOSIT_NATIVE: {
        if (r->chain_id != ARB_MAINNET || r->dest_chain_id != ROBINHOOD_MAINNET ||
            memcmp(r->token, arb_weth, 20) || memcmp(r->token_out, rh_weth, 20) ||
            !r->amount || r->amount > MAX_ACROSS_NATIVE ||
            !r->min_amount || r->min_amount > r->amount ||
            r->quote_timestamp == 0 || r->quote_timestamp > UINT32_MAX ||
            r->deadline == 0 || r->deadline > UINT32_MAX || r->deadline <= r->quote_timestamp ||
            now < UINT64_C(1700000000) || r->deadline <= now || r->deadline - now > 21600) return false;
        memcpy(t.to, arb_across_periphery, 20);
        t.value = r->amount;
        /* depositNative(address,address,bytes32,address,uint256,bytes32,uint256,uint256,bytes32,uint32,uint32,uint32,bytes) */
        selector(t.data, 0x609ea081);
        word_address(t.data + 4,   arb_across);       /* spokePool */
        word_address(t.data + 36,  owner);            /* depositor */
        word_address(t.data + 68,  owner);            /* recipient */
        word_address(t.data + 100, r->token);         /* inputToken (Arb WETH) */
        word_u64(t.data + 132, r->amount);            /* inputAmount */
        word_address(t.data + 164, r->token_out);     /* outputToken (RH WETH) */
        word_u64(t.data + 196, r->min_amount);        /* outputAmount */
        word_u64(t.data + 228, r->dest_chain_id);     /* destinationChainId */
        word_address(t.data + 260, r->recipient);     /* exclusiveRelayer */
        word_u64(t.data + 292, r->quote_timestamp);   /* quoteTimestamp */
        word_u64(t.data + 324, r->deadline);          /* fillDeadline */
        word_u64(t.data + 356, r->fee);               /* exclusivityParameter */
        word_u64(t.data + 388, 416);                  /* offset to empty bytes message */
        /* length word at 420..451 is zero */
        t.data_len = 452;
        break;
    }
    default:
        return false;
    }
    *out = t;
    return true;
}
