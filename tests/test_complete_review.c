#include "review.h"
#include "local_ui.h"
#include <assert.h>
#include <string.h>
static unsigned shown;
bool ui_confirm(const char *title,const char *const *lines,size_t n,int64_t us) {
    assert(!strcmp(title,"SIGN MESSAGE") && us>0);
    assert(n==19);
    for(unsigned i=2;i<18;i++) assert(strlen(lines[i])==20);
    assert(lines[17][19]=='Z' && lines[2][1]=='_');
    shown++;
    return true;
}
int main(void) {
    uint8_t msg[321],digest[32]={0};
    memset(msg,'A',sizeof(msg)); msg[1]=' '; msg[319]='Z';
    assert(review_personal_message(msg,320,digest));
    assert(!review_personal_message(msg,321,digest));
    msg[300]=0;
    assert(!review_personal_message(msg,320,digest));
    msg[300]='_';
    assert(!review_personal_message(msg,320,digest));
    assert(shown==1);
}
