#include "wallet_session_signer.h"
#include "agent_policy.h"
#include "../../firmware/main/generate_wallet.h"
#include "nvs.h"
#include <wally_bip39.h>
#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <sys/random.h>

static uint8_t record[256]; static size_t stored;
int nvs_open(const char *ns,int mode,nvs_handle_t *h) {
    assert(!strcmp(ns,"agent_vault")); (void)mode; *h=1; return ESP_OK;
}
int nvs_get_blob(nvs_handle_t h,const char *key,void *p,size_t *n) {
    (void)h; assert(!strcmp(key,"seed_v1"));
    if (!stored) return ESP_ERR_NVS_NOT_FOUND;
    if (p) {assert(*n>=stored); memcpy(p,record,stored);}
    *n=stored; return ESP_OK;
}
int nvs_set_blob(nvs_handle_t h,const char *key,const void *p,size_t n) {
    (void)h; assert(!strcmp(key,"seed_v1") && n<=sizeof(record));
    memcpy(record,p,n); stored=n; return ESP_OK;
}
int nvs_erase_key(nvs_handle_t h,const char *k) {(void)h;(void)k;stored=0;return ESP_OK;}
int nvs_commit(nvs_handle_t h) {(void)h;return ESP_OK;}
void nvs_close(nvs_handle_t h) {(void)h;}
void esp_fill_random(void *p,size_t n) {assert(getrandom(p,n,0)==(ssize_t)n);}
static uint8_t restored[64];
static bool capture_oled(const char *phrase, unsigned count) {
    unsigned actual=1;
    for (const char *p=phrase; *p; ++p) if (*p==' ') ++actual;
    assert(actual==count);
    assert(bip39_mnemonic_validate(NULL,phrase)==WALLY_OK);
    return bip39_mnemonic_to_seed512(phrase,"test-only",restored,64)==WALLY_OK;
}
static bool cancel_oled(const char *phrase, unsigned count) {
    (void)phrase;
    (void)count;
    return false;
}
static void check_generation(void) {
    uint8_t pc[32]={1},curby[32]={2},seed[64],first[64],zero[64]={0};
    for (unsigned words=12; words<=24; words+=12) {
        assert(generate_wallet_seed(pc,curby,words,"test-only",capture_oled,first));
        assert(!memcmp(first,restored,64));
        assert(generate_wallet_seed(pc,curby,words,"test-only",capture_oled,seed));
        assert(memcmp(first,seed,64)!=0);
        assert(generate_wallet_seed(pc,curby,words,"test-only",cancel_oled,seed)==false);
        assert(!memcmp(seed,zero,64));
    }
    assert(!generate_wallet_seed(pc,curby,15,"test-only",capture_oled,seed));
    assert(!generate_wallet_seed(pc,curby,12,"",capture_oled,seed));
    fprintf(stderr,"Generated 12/24, restored, checked fresh device input and cancellation.\n");
}
static bool confirmed(const uint8_t digest[32],const char *const *lines,size_t n,int64_t life) {
    return digest && lines && n && life>0;
}
int main(void) {
    check_generation();
    const char *words="abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    uint8_t qr[]="companion-vault:v1:1111111111111111111111111111111111111111111111111111111111111111";
    uint8_t seed[64],owner[20],digest[32];
    assert(bip39_mnemonic_to_seed512(words,"TREZOR",seed,sizeof(seed))==0);
    assert(wallet_vault_provision_seed_qr(qr,sizeof(qr)-1,seed,confirmed,1000000));
    assert(!wallet_vault_provision_seed_qr(qr,sizeof(qr)-1,seed,confirmed,1000000));
    const wallet_vault_signer_ops_t *ops=companion_wallet_signer_ops();
    qr[20]='2'; assert(!wallet_vault_unlock_qr(qr,sizeof(qr)-1,ops));
    qr[20]='1'; assert(wallet_vault_unlock_qr(qr,sizeof(qr)-1,ops));
    assert(wallet_vault_session_address(owner));
    ap_request_t r={.op=AP_AAVE_SUPPLY,.chain_id=84532,.nonce=3,.gas_limit=200000,
        .max_fee_per_gas=50000000,.max_priority_fee_per_gas=1000000,.amount=1000000,
        .token={0xba,0x50,0xcd,0x2a,0x20,0xf6,0xda,0x35,0xd7,0x88,0x63,0x9e,0x58,0x1b,0xca,0x8d,0x0b,0x5d,0x4d,0x5f}};
    ap_tx_t tx; assert(ap_build(&r,owner,0,&tx));
    evm1559_call_t c={"84532","3","1000000","50000000","200000",tx.to,"0",tx.data,tx.data_len};
    evm1559_prepared_t pre; assert(evm1559_prepare_call(&c,&pre)==EVM1559_OK);
    memcpy(digest,pre.review_digest,32);
    size_t size=0; uint8_t raw[EVM1559_MAX_RAW_TX_SIZE];
    assert(evm1559_sign_prepared(&pre,digest,companion_wallet_signer_backend(),raw,sizeof(raw),&size)==EVM1559_OK);
    printf("0x"); for (size_t i=0;i<size;i++) printf("%02x",raw[i]); puts("");
    wallet_vault_lock();
    assert(evm1559_sign_prepared(&pre,digest,companion_wallet_signer_backend(),raw,sizeof(raw),&size)!=EVM1559_OK);
    return 0;
}
