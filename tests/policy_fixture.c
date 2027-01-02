#include "agent_policy.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

static const uint8_t owner[20] = {1};
static const uint8_t dest[20] = {2};
static const uint8_t base[20] = {0xba,0x50,0xcd,0x2a,0x20,0xf6,0xda,0x35,0xd7,0x88,0x63,0x9e,0x58,0x1b,0xca,0x8d,0x0b,0x5d,0x4d,0x5f};
static const uint8_t usdc[20] = {0x1c,0x7d,0x4b,0x19,0x6c,0xb0,0xc7,0xb0,0x1d,0x74,0x3f,0xbc,0x61,0x16,0xa9,0x02,0x37,0x9c,0x72,0x38};
static const uint8_t weth[20] = {0xff,0xf9,0x97,0x67,0x82,0xd4,0x6c,0xc0,0x56,0x30,0xd1,0xf6,0xeb,0xab,0x18,0xb2,0x32,0x4d,0x6b,0x14};
static const uint8_t link[20] = {0x81,0x0d,0x46,0xf9,0xa9,0x02,0x7e,0x28,0xf9,0xb0,0x1f,0x75,0xe2,0xbd,0xde,0x83,0x9d,0xa6,0x11,0x15};
static const uint8_t rh_nvda[20] = {0xd0,0x60,0x1c,0xe1,0x57,0xdb,0x5b,0xdc,0x31,0x62,0xbb,0xac,0x2a,0x2c,0x8a,0xf5,0x32,0x0d,0x9e,0xec};
static const uint8_t rh_usdg[20] = {0x5f,0xc5,0x36,0x0d,0x04,0x00,0xa0,0xfd,0x4f,0x2a,0xf5,0x52,0xad,0xd0,0x42,0xd7,0x16,0xf1,0xd1,0x68};
static const uint8_t rh_uso[20]  = {0xa3,0x0f,0xa3,0x6d,0xb7,0x67,0xad,0x9e,0xd3,0xf7,0xa6,0x0f,0xc7,0x95,0x26,0xfb,0x4d,0x56,0xd3,0x44};
static void hex(const uint8_t *a,size_t n) { for(size_t i=0;i<n;i++) printf("%02x",a[i]); }
static ap_request_t request(void) {
    ap_request_t r = {0}; r.chain_id=11155111; r.gas_limit=100000; r.max_fee_per_gas=1000000000;
    r.max_priority_fee_per_gas=1000000; r.amount=100; r.amount2=200; r.min_amount=90; r.min_amount2=180;
    r.position_id=7; r.liquidity=30; r.deadline=1800000300; r.fee=3000; r.tick_lower=-60; r.tick_upper=60;
    memcpy(r.token,usdc,20); memcpy(r.token_out,weth,20); memcpy(r.recipient,dest,20); return r;
}
int main(void) {
    ap_tx_t t; ap_request_t r;
    for(int op=AP_NATIVE_TRANSFER;op<=AP_UNI_COLLECT;op++) {
        r=request(); r.op=(ap_op_t)op;
        if(op==AP_NATIVE_TRANSFER) r.gas_limit=21000;
        if(op==AP_APPROVE || op==AP_AAVE_SUPPLY || op==AP_AAVE_WITHDRAW) {
            r.chain_id=84532; memcpy(r.token,base,20); r.fee=1;
        }
        if(op==AP_UNI_MINT) r.position_id=0;
        assert(ap_build(&r,owner,1800000000,&t));
        printf("%d ",op); hex(t.to,20); printf(" "); hex(t.data,t.data_len); printf(" %llu\n",(unsigned long long)t.value);
    }
    r=request(); r.op=AP_UNI_SWAP; r.chain_id=1; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_UNI_SWAP; r.deadline=1800000601; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_UNI_SWAP; r.min_amount=0; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_UNI_MINT; r.position_id=0; r.tick_lower=-61; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_APPROVE; r.chain_id=84532; r.fee=1; r.amount=0; memcpy(r.token,base,20); assert(ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_APPROVE; r.fee=99; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_ERC20_TRANSFER; r.amount=100000000001ULL; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_ERC20_TRANSFER; r.amount=100000000000ULL; assert(ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_UNI_COLLECT; r.max_fee_per_gas=30000000000; r.gas_limit=2500000; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_AAVE_SUPPLY; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_UNI_INCREASE; r.position_id=0; assert(!ap_build(&r,owner,1800000000,&t));

    r=request(); r.op=AP_AAVE_BORROW; r.chain_id=84532; memcpy(r.token,link,20); r.amount=100;
    assert(ap_build(&r,owner,1800000000,&t));
    printf("%d ", AP_AAVE_BORROW); hex(t.to,20); printf(" "); hex(t.data,t.data_len); printf(" %llu\n",(unsigned long long)t.value);
    r=request(); r.op=AP_AAVE_REPAY; r.chain_id=84532; memcpy(r.token,link,20); r.amount=100;
    assert(ap_build(&r,owner,1800000000,&t));
    printf("%d ", AP_AAVE_REPAY); hex(t.to,20); printf(" "); hex(t.data,t.data_len); printf(" %llu\n",(unsigned long long)t.value);
    r=request(); r.op=AP_APPROVE; r.chain_id=84532; r.fee=1; r.amount=100; memcpy(r.token,link,20);
    assert(ap_build(&r,owner,1800000000,&t));
    printf("12 "); hex(t.to,20); printf(" "); hex(t.data,t.data_len); printf(" %llu\n",(unsigned long long)t.value);
    r=request(); r.op=AP_AAVE_BORROW; r.chain_id=84532; memcpy(r.token,base,20); assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_AAVE_BORROW; r.chain_id=84532; memcpy(r.token,link,20); r.amount=10000000000000000001ULL; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_AAVE_BORROW; r.chain_id=84532; memcpy(r.token,link,20); r.amount=10000000000000000000ULL; assert(ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_UNI_SWAP; r.token[0]=0xff; memcpy(r.token,weth,20); memcpy(r.token_out,usdc,20); r.amount=5000000000000000000ULL; r.min_amount=1; assert(ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_UNI_SWAP; memcpy(r.token,weth,20); memcpy(r.token_out,usdc,20); r.amount=5000000000000000001ULL; r.min_amount=1; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_AAVE_REPAY; r.chain_id=11155111; memcpy(r.token,link,20); assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_ERC20_TRANSFER; r.chain_id=84532; memcpy(r.token,link,20); r.recipient[0]=2; assert(!ap_build(&r,owner,1800000000,&t));

    /* WETH9 wrap / unwrap on Ethereum Sepolia */
    r=request(); r.op=AP_WETH_WRAP; r.chain_id=11155111; r.amount=1000000000000000ULL;
    assert(ap_build(&r,owner,1800000000,&t));
    printf("13 "); hex(t.to,20); printf(" "); hex(t.data,t.data_len); printf(" %llu\n",(unsigned long long)t.value);
    r=request(); r.op=AP_WETH_UNWRAP; r.chain_id=11155111; r.amount=500000000000000ULL;
    assert(ap_build(&r,owner,1800000000,&t));
    printf("14 "); hex(t.to,20); printf(" "); hex(t.data,t.data_len); printf(" %llu\n",(unsigned long long)t.value);
    r=request(); r.op=AP_WETH_WRAP; r.chain_id=84532; r.amount=1; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_WETH_WRAP; r.chain_id=11155111; r.amount=0; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_WETH_WRAP; r.chain_id=11155111; r.amount=5000000000000000001ULL; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_WETH_WRAP; r.chain_id=11155111; r.amount=5000000000000000000ULL; assert(ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_WETH_UNWRAP; r.chain_id=84532; r.amount=1; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_WETH_UNWRAP; r.chain_id=11155111; r.amount=0; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_WETH_UNWRAP; r.chain_id=11155111; r.amount=5000000000000000001ULL; assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.op=AP_WETH_UNWRAP; r.chain_id=11155111; r.amount=5000000000000000000ULL; assert(ap_build(&r,owner,1800000000,&t));
    r=request(); r.chain_id=4663; r.op=AP_UNI_SWAP; r.fee=500;
    memcpy(r.token,rh_usdg,20); memcpy(r.token_out,rh_nvda,20);
    assert(ap_build(&r,owner,1800000000,&t));
    r.deadline++;
    assert(!ap_build(&r,owner,1800000000,&t));
    r.deadline--; r.fee=3000;
    assert(!ap_build(&r,owner,1800000000,&t));
    r.op=AP_APPROVE; r.fee=3;
    assert(ap_build(&r,owner,1800000000,&t));
    r.amount=UINT64_MAX;
    assert(!ap_build(&r,owner,1800000000,&t));
    r=request(); r.chain_id=4663; r.op=AP_UNI_SWAP; r.fee=3000;
    memcpy(r.token,rh_usdg,20); memcpy(r.token_out,rh_uso,20);
    assert(ap_build(&r,owner,1800000000,&t));
    r.fee=500;
    assert(!ap_build(&r,owner,1800000000,&t));
    r.fee=3000; memcpy(r.token,rh_uso,20); memcpy(r.token_out,rh_usdg,20);
    assert(ap_build(&r,owner,1800000000,&t));
    /* Robinhood Uniswap v3 LP ops (one-sided USDG on USO/USDG fee 3000) */
    r=request(); r.chain_id=4663; r.op=AP_APPROVE; r.fee=2; r.amount=8500000;
    memcpy(r.token,rh_usdg,20); assert(ap_build(&r,owner,1800000000,&t));
    r=request(); r.chain_id=4663; r.op=AP_UNI_MINT; r.fee=3000; r.position_id=0;
    memcpy(r.token,rh_usdg,20); memcpy(r.token_out,rh_uso,20);
    r.tick_lower=226200; r.tick_upper=227280;
    r.amount=8500000; r.min_amount=8457500; r.amount2=0; r.min_amount2=0;
    assert(ap_build(&r,owner,1800000000,&t));
    r.amount=10000001; r.min_amount=9950000; assert(!ap_build(&r,owner,1800000000,&t));
    r.amount=8500000; r.min_amount=8457500; r.fee=500; assert(!ap_build(&r,owner,1800000000,&t));
    r.fee=3000; r.op=AP_UNI_INCREASE; r.position_id=42; assert(ap_build(&r,owner,1800000000,&t));
    r.op=AP_UNI_DECREASE; r.liquidity=1000; assert(ap_build(&r,owner,1800000000,&t));
    r.op=AP_UNI_COLLECT; assert(ap_build(&r,owner,1800000000,&t));
    r.op=AP_UNI_BURN; assert(ap_build(&r,owner,1800000000,&t));
    return 0;
}
