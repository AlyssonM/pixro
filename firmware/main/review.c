#include "review.h"
#include "local_ui.h"
#include <inttypes.h>
#include <stdarg.h>
#include <stdio.h>
#include <string.h>
#include <math.h>

typedef struct {
    char text[24][80];
    const char *lines[24];
    size_t count;
    bool complete;
} review_t;

static void line(review_t *review, const char *format, ...) {
    if (review->count >= sizeof(review->lines)/sizeof(review->lines[0])) {
        review->complete = false;
        return;
    }
    char *dest = review->text[review->count];
    va_list args;
    va_start(args, format);
    int n = vsnprintf(dest, sizeof(review->text[0]), format, args);
    va_end(args);
    if (n < 0 || (size_t)n >= sizeof(review->text[0])) review->complete = false;
    review->lines[review->count++] = dest;
}

static void address_line(review_t *review, const char *label, const uint8_t address[20]) {
    char text[41];
    for (unsigned i=0; i<20; i++) snprintf(text + i*2, 3, "%02x", address[i]);
    line(review,"%s 0x%s",label,text);
}

/* Full 20-byte token matching (defense-in-depth alongside ap_build). */
static const uint8_t review_link[20] = {0x81,0x0d,0x46,0xf9,0xa9,0x02,0x7e,0x28,0xf9,0xb0,0x1f,0x75,0xe2,0xbd,0xde,0x83,0x9d,0xa6,0x11,0x15};
static const uint8_t review_eth_weth[20] = {0xff,0xf9,0x97,0x67,0x82,0xd4,0x6c,0xc0,0x56,0x30,0xd1,0xf6,0xeb,0xab,0x18,0xb2,0x32,0x4d,0x6b,0x14};
static const uint8_t review_eth_usdc[20] = {0x1c,0x7d,0x4b,0x19,0x6c,0xb0,0xc7,0xb0,0x1d,0x74,0x3f,0xbc,0x61,0x16,0xa9,0x02,0x37,0x9c,0x72,0x38};
static const uint8_t review_base_sep_usdc[20] = {0xba,0x50,0xcd,0x2a,0x20,0xf6,0xda,0x35,0xd7,0x88,0x63,0x9e,0x58,0x1b,0xca,0x8d,0x0b,0x5d,0x4d,0x5f};
static const uint8_t review_base_usdc[20] = {0x83,0x35,0x89,0xfc,0xd6,0xed,0xb6,0xe0,0x8f,0x4c,0x7c,0x32,0xd4,0xf7,0x1b,0x54,0xbd,0xa0,0x29,0x13};
static const uint8_t review_arb_usdc[20] = {0xaf,0x88,0xd0,0x65,0xe7,0x7c,0x8c,0xc2,0x23,0x93,0x27,0xc5,0xed,0xb3,0xa4,0x32,0x26,0x8e,0x58,0x31};
static const uint8_t review_bsc_usdc[20] = {0x8a,0xc7,0x6a,0x51,0xcc,0x95,0x0d,0x98,0x22,0xd6,0x8b,0x83,0xfe,0x1a,0xd9,0x7b,0x32,0xcd,0x58,0x0d};
static const uint8_t review_bsc_usdt[20] = {0x55,0xd3,0x98,0x32,0x6f,0x99,0x05,0x9f,0xf7,0x75,0x48,0x52,0x46,0x99,0x90,0x27,0xb3,0x19,0x79,0x55};
static const uint8_t review_pol_usdc[20] = {0x3c,0x49,0x9c,0x54,0x2c,0xef,0x5e,0x38,0x11,0xe1,0x19,0x2c,0xe7,0x0d,0x8c,0xc0,0x3d,0x5c,0x33,0x59};
static const uint8_t review_arb_weth[20] = {0x82,0xaf,0x49,0x44,0x7d,0x8a,0x07,0xe3,0xbd,0x95,0xbd,0x0d,0x56,0xf3,0x52,0x41,0x52,0x3f,0xba,0xb1};
static const uint8_t review_rh_nvda[20]  = {0xd0,0x60,0x1c,0xe1,0x57,0xdb,0x5b,0xdc,0x31,0x62,0xbb,0xac,0x2a,0x2c,0x8a,0xf5,0x32,0x0d,0x9e,0xec};
static const uint8_t review_rh_spy[20]   = {0x11,0x7c,0xc2,0x13,0x3c,0x37,0xb7,0x21,0xf4,0x9d,0xe2,0xa7,0xa7,0x48,0x33,0x23,0x2b,0x3b,0x4c,0x0c};
static const uint8_t review_rh_tsla[20]  = {0x32,0x2f,0x09,0x29,0xc4,0x62,0x5e,0xd5,0xba,0xd8,0x73,0xc9,0x52,0x08,0xd5,0x4e,0x1c,0x00,0x3b,0x2d};
static const uint8_t review_rh_aapl[20]  = {0xaf,0x3d,0x76,0xf1,0x83,0x4a,0x1d,0x42,0x57,0x80,0x94,0x3c,0x99,0xea,0x8a,0x60,0x8f,0x8a,0x93,0xf9};
static const uint8_t review_rh_uso[20]   = {0xa3,0x0f,0xa3,0x6d,0xb7,0x67,0xad,0x9e,0xd3,0xf7,0xa6,0x0f,0xc7,0x95,0x26,0xfb,0x4d,0x56,0xd3,0x44};
static const uint8_t review_rh_usdg[20]  = {0x5f,0xc5,0x36,0x0d,0x04,0x00,0xa0,0xfd,0x4f,0x2a,0xf5,0x52,0xad,0xd0,0x42,0xd7,0x16,0xf1,0xd1,0x68};
static const uint8_t review_rh_weth[20]  = {0x0b,0xd7,0xd3,0x08,0xf8,0xe1,0x63,0x9f,0xab,0x98,0x8d,0xf1,0x8a,0x80,0x11,0xf4,0x1e,0xac,0xad,0x73};

static bool is_mainnet_chain(uint64_t chain_id) {
    return chain_id == 8453 || chain_id == 42161 || chain_id == 56 || chain_id == 137 || chain_id == 4663;
}

static const char *chain_label(uint64_t chain_id) {
    switch (chain_id) {
    case 84532:    return "BASE SEPOLIA";
    case 11155111: return "ETHEREUM SEPOLIA";
    case 8453:     return "BASE MAINNET";
    case 42161:    return "ARB MAINNET";
    case 56:       return "BSC MAINNET";
    case 137:      return "POL MAINNET";
    case 4663:     return "ROBINHOOD MAINNET";
    default:       return "UNKNOWN CHAIN";
    }
}

static const char *native_symbol(uint64_t chain_id) {
    if (chain_id == 56) return "BNB";
    if (chain_id == 137) return "POL";
    return "ETH";
}

static const char *asset_on(uint64_t chain_id, const uint8_t token[20]) {
    if (chain_id == 84532) {
        if (!memcmp(token, review_link, 20)) return "LINK";
        if (!memcmp(token, review_base_sep_usdc, 20)) return "USDC";
    } else if (chain_id == 11155111) {
        if (!memcmp(token, review_eth_weth, 20)) return "WETH";
        if (!memcmp(token, review_eth_usdc, 20)) return "USDC";
    } else if (chain_id == 8453 && !memcmp(token, review_base_usdc, 20)) {
        return "USDC";
    } else if (chain_id == 42161) {
        if (!memcmp(token, review_arb_usdc, 20)) return "USDC";
        if (!memcmp(token, review_arb_weth, 20)) return "WETH";
    } else if (chain_id == 56) {
        if (!memcmp(token, review_bsc_usdc, 20)) return "USDC";
        if (!memcmp(token, review_bsc_usdt, 20)) return "USDT";
    } else if (chain_id == 137 && !memcmp(token, review_pol_usdc, 20)) {
        return "USDC";
    } else if (chain_id == 4663) {
        if (!memcmp(token, review_rh_nvda, 20)) return "NVDA";
        if (!memcmp(token, review_rh_spy, 20)) return "SPY";
        if (!memcmp(token, review_rh_tsla, 20)) return "TSLA";
        if (!memcmp(token, review_rh_aapl, 20)) return "AAPL";
        if (!memcmp(token, review_rh_uso, 20)) return "USO";
        if (!memcmp(token, review_rh_usdg, 20)) return "USDG";
        if (!memcmp(token, review_rh_weth, 20)) return "WETH";
    }
    return "TOKEN";
}

static const char *asset(const ap_request_t *req, const uint8_t token[20]) {
    return asset_on(req->chain_id, token);
}

static int token_decimals(uint64_t chain_id, const char *symbol) {
    /* Binance-Peg USDC and USDT on BSC (56) use 18 decimals! */
    if (chain_id == 56) return 18;
    return (strcmp(symbol, "USDC") == 0 || strcmp(symbol, "USDG") == 0) ? 6 : 18;
}

static void quantity(review_t *review, uint64_t chain_id, const char *label, uint64_t value, const char *symbol) {
    int digits = token_decimals(chain_id, symbol);
    uint64_t divisor = digits == 6 ? UINT64_C(1000000) : UINT64_C(1000000000000000000);
    char fraction[24];
    snprintf(fraction,sizeof(fraction),"%0*" PRIu64,digits,value%divisor);
    size_t len = strlen(fraction);
    while (len && fraction[len-1]=='0') fraction[--len]=0;
    line(review,"%s %" PRIu64 "%s%s %s",label,value/divisor,len?".":"",fraction,symbol);
}

bool review_transaction(const ap_request_t *r, const ap_tx_t *tx, const uint8_t owner[20]) {
    static const char *names[] = {"SEND NATIVE","SEND TOKEN","SET ALLOWANCE","AAVE SUPPLY",
        "AAVE WITHDRAW","UNISWAP SWAP","MINT LP","INCREASE LP","DECREASE LP","COLLECT LP",
        "AAVE BORROW","AAVE REPAY","WRAP ETH->WETH","UNWRAP WETH->ETH",
        "ACROSS BRIDGE","ACROSS BRIDGE ETH","BURN LP"};
    if ((unsigned)r->op >= sizeof(names)/sizeof(names[0])) return false;
    review_t view = {.complete=true};
    bool mainnet = is_mainnet_chain(r->chain_id);
    const char *native = native_symbol(r->chain_id);
    const char *symbol = asset(r,r->token);
    const char *symbol2 = asset(r,r->token_out);
    if (mainnet) line(&view,"!MAINNET REAL FUNDS!");
    line(&view,"%s",r->op==AP_NATIVE_TRANSFER ? (r->chain_id==56?"SEND BNB":r->chain_id==137?"SEND POL":"SEND ETH") : names[r->op]);
    line(&view,"%s",chain_label(r->chain_id));
    if (r->op == AP_NATIVE_TRANSFER || r->op == AP_ERC20_TRANSFER) {
        quantity(&view,r->chain_id,"Send",r->amount,r->op==AP_NATIVE_TRANSFER?native:symbol);
        address_line(&view,"Recipient",r->recipient);
    } else if (r->op == AP_APPROVE) {
        line(&view,"Spender %s",r->fee==1?"AAVE POOL":r->fee==2?"UNI LP MANAGER":r->fee==3?"UNI ROUTER":"ACROSS SPOKEPOOL");
        quantity(&view,r->chain_id,"Allowance",r->amount,symbol);
    } else if (r->op == AP_AAVE_SUPPLY || r->op == AP_AAVE_WITHDRAW) {
        quantity(&view,r->chain_id,"Amount",r->amount,symbol);
        address_line(&view,"For own account",owner);
    } else if (r->op == AP_AAVE_BORROW || r->op == AP_AAVE_REPAY) {
        quantity(&view,r->chain_id,"Amount",r->amount,symbol);
        line(&view,"Variable rate");
        address_line(&view,"For own account",owner);
    } else if (r->op == AP_WETH_WRAP || r->op == AP_WETH_UNWRAP) {
        if (r->op == AP_WETH_WRAP) {
            quantity(&view,r->chain_id,"Wrap",r->amount,"ETH");
            line(&view,"Receive WETH 1:1");
        } else {
            quantity(&view,r->chain_id,"Unwrap",r->amount,"WETH");
            line(&view,"Receive ETH 1:1");
        }
    } else if (r->op == AP_ACROSS_DEPOSIT || r->op == AP_ACROSS_DEPOSIT_NATIVE) {
        const char *out_sym = r->op == AP_ACROSS_DEPOSIT_NATIVE ? "ETH" : asset_on(r->dest_chain_id, r->token_out);
        const char *in_sym  = r->op == AP_ACROSS_DEPOSIT_NATIVE ? "ETH" : symbol;
        line(&view,"To %s",chain_label(r->dest_chain_id));
        quantity(&view,r->chain_id,"Pay",r->amount,in_sym);
        quantity(&view,r->dest_chain_id,"Min recv",r->min_amount,out_sym);
        if (r->amount > 0 && r->amount >= r->min_amount) {
            double slip = ((double)(r->amount - r->min_amount) * 100.0) / (double)r->amount;
            line(&view,"Max fee/slip %.2f%%",slip);
        }
        address_line(&view,"Dest",owner);
        line(&view,"Deadline UTC %" PRIu64,r->deadline);
    } else {
        line(&view,"Pool %s/%s fee %" PRIu32 " ppm",symbol,symbol2,r->fee);
        if (r->op == AP_UNI_SWAP) {
            quantity(&view,r->chain_id,"Pay",r->amount,symbol);
            quantity(&view,r->chain_id,"Min recv",r->min_amount,symbol2);
            if (r->amount > 0 && r->min_amount > 0) {
                double in_d  = (double)r->amount / (token_decimals(r->chain_id, symbol) == 6 ? 1e6 : 1e18);
                double out_d = (double)r->min_amount / (token_decimals(r->chain_id, symbol2) == 6 ? 1e6 : 1e18);
                if (out_d > 0.0 && in_d > 0.0) {
                    if (strcmp(symbol, "USDG") == 0 || strcmp(symbol, "USDC") == 0) {
                        line(&view,"Max px %.2f %s/%s", in_d / out_d, symbol, symbol2);
                    } else if (strcmp(symbol2, "USDG") == 0 || strcmp(symbol2, "USDC") == 0) {
                        line(&view,"Min px %.2f %s/%s", out_d / in_d, symbol2, symbol);
                    }
                }
            }
        }
        if (r->op == AP_UNI_MINT || r->op == AP_UNI_INCREASE) {
            quantity(&view,r->chain_id,"Max input",r->amount,symbol);
            quantity(&view,r->chain_id,"Max input",r->amount2,symbol2);
        }
        if (r->op == AP_UNI_MINT) {
            line(&view,"Ticks %" PRId32 " to %" PRId32,r->tick_lower,r->tick_upper);
            int d0 = token_decimals(r->chain_id, symbol);
            int d1 = token_decimals(r->chain_id, symbol2);
            double raw_lo = pow(1.0001, (double)r->tick_lower);
            double raw_hi = pow(1.0001, (double)r->tick_upper);
            if (raw_lo > 0.0 && raw_hi > 0.0) {
                if (strcmp(symbol, "USDG") == 0 || strcmp(symbol, "USDC") == 0) {
                    double scale = pow(10.0, (double)(d1 - d0));
                    line(&view,"Range %.2f-%.2f %s/%s", scale / raw_hi, scale / raw_lo, symbol, symbol2);
                } else if (strcmp(symbol2, "USDG") == 0 || strcmp(symbol2, "USDC") == 0) {
                    double scale = pow(10.0, (double)(d0 - d1));
                    line(&view,"Range %.2f-%.2f %s/%s", raw_lo * scale, raw_hi * scale, symbol2, symbol);
                }
            }
        }
        if (r->op == AP_UNI_DECREASE) line(&view,"Remove liquidity %" PRIu64,r->liquidity);
        if (r->op == AP_UNI_MINT || r->op == AP_UNI_INCREASE || r->op == AP_UNI_DECREASE) {
            quantity(&view,r->chain_id,"Minimum",r->min_amount,symbol);
            quantity(&view,r->chain_id,"Minimum",r->min_amount2,symbol2);
        }
        if (r->op == AP_UNI_INCREASE || r->op == AP_UNI_DECREASE || r->op == AP_UNI_COLLECT || r->op == AP_UNI_BURN)
            line(&view,"Verify NFT id %" PRIu64,r->position_id);
        if (r->op == AP_UNI_SWAP || r->op == AP_UNI_MINT || r->op == AP_UNI_COLLECT)
            address_line(&view,"Receive at",owner);
        if (r->op == AP_UNI_COLLECT) line(&view,"Collect all owed");
        else if (r->op == AP_UNI_BURN) line(&view,"Burn empty LP NFT");
        else line(&view,"Deadline UTC epoch %" PRIu64,r->deadline);
    }
    if (r->op!=AP_NATIVE_TRANSFER) address_line(&view,"Contract",tx->to);
    line(&view,"Nonce %" PRIu64,r->nonce);
    quantity(&view,r->chain_id,"Max fee",r->gas_limit*r->max_fee_per_gas,native);
    if (r->chain_id==84532 || r->chain_id==8453 || r->chain_id==42161 || r->chain_id==4663) line(&view,"L1 data fee extra");
    return view.complete && ui_confirm(mainnet?"MAINNET SIGN TX":"SIGN TRANSACTION",view.lines,view.count,110000000);
}

// Require every byte to be readable using the actual LCD font. Spaces
// become visible underlines, so literal underscores are excluded.
bool review_personal_message(const uint8_t *message,size_t len,const uint8_t digest[32]) {
    if(!message || !digest || !len || len>320) return false;
    review_t view={.complete=true};
    line(&view,"EIP-191 %u bytes",(unsigned)len);
    line(&view,"_ means space");
    char chunk[21]={0};
    for(size_t i=0;i<len;i++) {
        uint8_t c=message[i];
        if(!c || !((c>='a' && c<='z') || (c>='A' && c<='Z') ||
           (c>='0' && c<='9') || strchr(" :.-/>+,()!*=",c))) return false;
        chunk[i%20]=c==' '?'_':(char)c;
        if(i%20==19 || i+1==len) {
            chunk[i%20+1]=0;
            line(&view,"%s",chunk);
        }
    }
    line(&view,"End of message");
    return view.complete && ui_confirm("SIGN MESSAGE",view.lines,view.count,110000000);
}
