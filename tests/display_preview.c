#include <stdlib.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include "display.inc"

static void save(const char *name) {
    char path[100];
    snprintf(path,sizeof(path),"build/%s.rgb",name);
    FILE *out=fopen(path,"wb");
    if(!out) exit(1);
    for(int y=0;y<135;y++) for(int x=0;x<240;x++) {
        unsigned c=pixel_at(x,y);
        fputc((c>>11)*255/31,out);
        fputc(((c>>5)&63)*255/63,out);
        fputc((c&31)*255/31,out);
    }
    fclose(out);
    memset(screen,0,sizeof(screen));
}
int main(void) {
    draw_home(true,"0x9858...da94",false); save("open");
    draw_home(true,NULL,false); save("locked");
    draw_home(true,"0x9858...da94",true); save("agent");
    draw_home(false,NULL,false); save("setup");
    draw_menu("LOCK",0,false); save("lock");
    draw_menu("PAIR USB",1,false); save("pair");
    draw_menu("EXIT",2,false); save("exit");
    draw_menu("UNLOCK",0,true); save("unlock");
    draw_menu("EXIT",2,true); save("back");
    draw_menu("IMPORT SEED",0,false); save("import");
    row(0,"UNLOCK"); row(3,"***7----"); row(6,"Hold Top: Back"); row(7,"Top: Next  Bottom OK"); save("pin");
    row(0,"MAINNET SIGN TX"); row(1,"!MAINNET REAL FUNDS!"); row(2,"SEND ETH");
    row(3,"ROBINHOOD MAINNET"); row(4,"Send 0.001 ETH"); row(5,"Recipient");
    row(6,"1/3 Top: Cancel"); row(7,"Bottom: Next"); save("review");
    return 0;
}
