#include <assert.h>
#include <stdio.h>
#include "word_picker.h"

static char dictionary[2048][10];
const char *bip39_get_word_by_index(const struct words *list, size_t i) {
    assert(!list && i<2048);
    return dictionary[i];
}

static void test_input(void);
int main(void) {
    FILE *f=fopen("firmware/components/libwally-core/upstream/src/data/wordlists/english.txt","r");
    assert(f);
    for(unsigned i=0;i<2048;i++) assert(fscanf(f,"%9s",dictionary[i])==1);
    fclose(f);
    test_input();
    assert(!word_options("zzzz").count);
    for(unsigned i=0;i<2048;i++) {
        char prefix[9]={0};
        for(unsigned n=0;;n++) {
            assert(n<=4);
            word_options_t menu=word_options(prefix);
            assert(menu.count && menu.count<=27);
            unsigned j=0;
            for(;j<menu.count;j++) {
                if(menu.words[j] && !strcmp(menu.words[j],dictionary[i])) break;
                if(!menu.words[j] && menu.letters[j]==dictionary[i][n]) break;
            }
            assert(j<menu.count);
            if(menu.words[j]) break;
            prefix[n]=menu.letters[j];
        }
    }
    puts("All 2048 English BIP39 words selectable");
    return 0;
}
#include <stdbool.h>
#include <stdint.h>
#include "wallet_vault.h"

typedef enum { CANCEL, ADVANCE, SELECT, HOLD, BACK } event_t;
static event_t events[4096];
static size_t pos, total;
static void push(event_t e) { assert(total<4096); events[total++]=e; }
static event_t input(void) { assert(pos<total); return events[pos++]; }
static void row(int n,const char *s) { (void)n; assert(strlen(s)<=20); }
static bool flush(void) { return true; }
static void secure_wipe(void *p,size_t n) { memset(p,0,n); }
static unsigned esp_random(void) { return 0; }
static void ui_status(const char *a,const char *b) { row(0,a); row(1,b); }

// Exercise the UI boundary only. Production checksum and derivation use libwally.
static const char *expected;
int bip39_mnemonic_validate(const struct words *list,const char *phrase) {
    assert(!list);
    return strcmp(expected,phrase) ? WALLY_EINVAL : WALLY_OK;
}
int bip39_mnemonic_to_seed512(const char *phrase,const char *extra,unsigned char *seed,size_t len) {
    assert(!strcmp(phrase,expected) && !*extra && len==64);
    memset(seed,1,len);
    return WALLY_OK;
}
#include "wallet_input.inc"

static void type_word(const char *word) {
    char prefix[9]={0};
    for(unsigned n=0;n<=4;n++) {
        word_options_t menu=word_options(prefix);
        for(unsigned j=0;j<menu.count;j++) {
            if(menu.words[j] && !strcmp(menu.words[j],word)) { push(SELECT); return; }
            if(!menu.words[j] && menu.letters[j]==word[n]) {
                push(SELECT);
                prefix[n]=word[n];
                break;
            }
            push(ADVANCE);
        }
    }
    assert(0);
}
static void test_input(void) {
    uint8_t pin[8],seed[64]={0};
    push(ADVANCE); push(SELECT); push(BACK);
    for(unsigned i=0;i<8;i++) {
        for(unsigned j=0;j<i;j++) push(ADVANCE);
        push(SELECT);
    }
    assert(ui_pin("PIN",pin) && !memcmp(pin,"01234567",8));
    push(CANCEL);
    assert(!ui_pin("PIN",pin));
    push(SELECT); push(CANCEL);
    assert(!ui_import(seed) && !seed[0]);
    for(unsigned count=12;count<=24;count+=12) {
        char phrase[216]={0};
        if(count==24) push(ADVANCE);
        push(SELECT);
        for(unsigned i=1;i<count;i++) {
            strcat(phrase,"abandon ");
            type_word("abandon");
        }
        const char *last=count==12?"about":"art";
        strcat(phrase,last);
        expected=phrase;
        type_word("abandon");
        push(SELECT);
        type_word(last);
        push(SELECT);
        assert(ui_import(seed) && seed[0] && pos==total);
    }
    char extra[129]={0};
    push(ADVANCE); push(SELECT); push(SELECT);
    push(ADVANCE); push(SELECT); push(ADVANCE); push(SELECT);
    for(int i=0;i<4;i++) push(ADVANCE);
    push(SELECT);
    assert(passphrase(extra) && !strcmp(extra,"aB") && pos==total);
    puts("PIN, cancellation, 12/24 words, checksum retry and passphrase UI passed");
}
