#pragma once
#include <string.h>
#include "wally_bip39.h"

typedef struct {
    unsigned count;
    char letters[27];
    const char *words[27];
} word_options_t;

// A complete word can also be a prefix (e.g. "act" and "action").
static word_options_t word_options(const char *prefix) {
    word_options_t out={0};
    size_t len=strlen(prefix);
    const char *first=NULL;
    unsigned matches=0;
    for(unsigned i=0;i<2048;i++) {
        const char *w=bip39_get_word_by_index(NULL,i);
        if(!w || strncmp(prefix,w,len)) continue;
        if(!matches++) first=w;
        if(!w[len]) out.words[out.count++]=w;
        else if(!out.count || out.letters[out.count-1]!=w[len])
            out.letters[out.count++]=w[len];
    }
    if(matches==1) { out.count=1; out.words[0]=first; }
    return out;
}
