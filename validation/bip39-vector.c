#include <assert.h>
#include <stdio.h>
#include <string.h>
#include <wally_bip39.h>
#include <wally_bip32.h>
#include <wally_core.h>
#include <wally_crypto.h>
#include "evm1559.h"
static void check(const char *pass,const char *seed_hex,const char *addr_hex) {
    const char *m="abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about";
    uint8_t seed[64], pub[65], hash[32]; size_t n=0;
    struct ext_key root={0},leaf={0};
    const uint32_t path[]={0x8000002c,0x8000003c,0x80000000,0,0};
    char text[129]={0};
    assert(bip39_mnemonic_validate(NULL,m)==WALLY_OK);
    assert(bip39_mnemonic_to_seed(m,pass,seed,sizeof(seed),&n)==WALLY_OK && n==64);
    for(size_t i=0;i<64;i++) sprintf(text+2*i,"%02x",seed[i]);
    assert(!strcmp(text,seed_hex));
    assert(bip32_key_from_seed(seed,sizeof(seed),BIP32_VER_MAIN_PRIVATE,0,&root)==WALLY_OK);
    assert(bip32_key_from_parent_path(&root,path,5,BIP32_FLAG_KEY_PRIVATE,&leaf)==WALLY_OK);
    assert(wally_ec_public_key_decompress(leaf.pub_key,sizeof(leaf.pub_key),pub,sizeof(pub))==WALLY_OK);
    evm1559_keccak256(pub+1,64,hash);
    memset(text,0,sizeof(text));
    for(size_t i=0;i<20;i++) sprintf(text+2*i,"%02x",hash[i+12]);
    assert(!strcmp(text,addr_hex));
    wally_bzero(seed,sizeof(seed)); wally_bzero(&root,sizeof(root)); wally_bzero(&leaf,sizeof(leaf));
}
int main(void) {
    assert(wally_init(0)==WALLY_OK);
    check(NULL,
      "5eb00bbddcf069084889a8ab9155568165f5c453ccb85e70811aaed6f6da5fc19a5ac40b389cd370d086206dec8aa6c43daea6690f20ad3d8d48b2d2ce9e38e4",
      "9858effd232b4033e47d90003d41ec34ecaeda94");
    /* Official BIP39 vector with passphrase TREZOR. */
    check("TREZOR",
      "c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04",
      "9c32f71d4db8fb9e1a58b0a80df79935e7256fa6");
    /* UTF-8 NFKD e + combining acute, normalized by the onboarding host. */
    check("e\xcc\x81",
      "f37f8652bf7004d4bd4ba7702e70e647f54965758656423dde58d64fa725c1e8be1b0416864e10f714c0730e46f9676079b4fd4f72fcf0c09a120ae65589c091",
      "ebe54cabedc37640a81af9fb7b1175a43f64cd10");
    puts("Public BIP39 seed and EVM address vectors match (empty, TREZOR, NFKD).");
    return 0;
}
