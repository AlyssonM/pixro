// 4-bit framebuffer shared by device and desktop preview. No heap or PSRAM.
enum { WIDTH=240, HEIGHT=135, BG=0, TEXT, MINT, MUTED, STRIP, SHADE, AMBER, DARK };
static uint8_t screen[WIDTH*HEIGHT/2];
static const uint16_t palette[]={
    0x10c3, 0xefbe, 0x67da, 0x9dd7, 0x19a7, 0x2cf1, 0xfda8, 0x08a2
};
static uint16_t pixel_at(int x,int y) {
    uint8_t b=screen[(y*WIDTH+x)/2];
    return palette[x%2 ? b>>4 : b&15];
}
static void box(int x,int y,int w,int h,uint8_t color) {
    for(int j=y;j<y+h;j++) for(int i=x;i<x+w;i++) {
        if(i<0 || j<0 || i>=WIDTH || j>=HEIGHT) continue;
        uint8_t *p=&screen[(j*WIDTH+i)/2];
        *p=i%2 ? (*p&15)|(color<<4) : (*p&240)|color;
    }
}
static const uint8_t letters[36][5] = {
 {0x7e,0x11,0x11,0x11,0x7e},{0x7f,0x49,0x49,0x49,0x36},
 {0x3e,0x41,0x41,0x41,0x22},{0x7f,0x41,0x41,0x22,0x1c},
 {0x7f,0x49,0x49,0x49,0x41},{0x7f,0x09,0x09,0x09,0x01},
 {0x3e,0x41,0x49,0x49,0x7a},{0x7f,0x08,0x08,0x08,0x7f},
 {0x00,0x41,0x7f,0x41,0x00},{0x20,0x40,0x41,0x3f,0x01},
 {0x7f,0x08,0x14,0x22,0x41},{0x7f,0x40,0x40,0x40,0x40},
 {0x7f,0x02,0x0c,0x02,0x7f},{0x7f,0x04,0x08,0x10,0x7f},
 {0x3e,0x41,0x41,0x41,0x3e},{0x7f,0x09,0x09,0x09,0x06},
 {0x3e,0x41,0x51,0x21,0x5e},{0x7f,0x09,0x19,0x29,0x46},
 {0x46,0x49,0x49,0x49,0x31},{0x01,0x01,0x7f,0x01,0x01},
 {0x3f,0x40,0x40,0x40,0x3f},{0x1f,0x20,0x40,0x20,0x1f},
 {0x3f,0x40,0x38,0x40,0x3f},{0x63,0x14,0x08,0x14,0x63},
 {0x07,0x08,0x70,0x08,0x07},{0x61,0x51,0x49,0x45,0x43},
 {0x3e,0x51,0x49,0x45,0x3e},{0x00,0x42,0x7f,0x40,0x00},
 {0x42,0x61,0x51,0x49,0x46},{0x21,0x41,0x45,0x4b,0x31},
 {0x18,0x14,0x12,0x7f,0x10},{0x27,0x45,0x45,0x45,0x39},
 {0x3c,0x4a,0x49,0x49,0x30},{0x01,0x71,0x09,0x05,0x03},
 {0x36,0x49,0x49,0x49,0x36},{0x06,0x49,0x49,0x29,0x1e}
};
static void glyph(char c,uint8_t v[5]) {
    memset(v,0,5);
    static const uint8_t lower[26][5]={
        {32,84,84,84,120},{127,72,68,68,56},{56,68,68,68,32},{56,68,68,72,127},
        {56,84,84,84,24},{8,126,9,1,2},{12,82,82,82,62},{127,8,4,4,120},
        {0,68,125,64,0},{32,64,68,61,0},{127,16,40,68,0},{0,65,127,64,0},
        {124,4,24,4,120},{124,8,4,4,120},{56,68,68,68,56},{124,20,20,20,8},
        {8,20,20,24,124},{124,8,4,4,8},{72,84,84,84,32},{4,63,68,64,32},
        {60,64,64,32,124},{28,32,64,32,28},{60,64,48,64,60},{68,40,16,40,68},
        {12,80,80,80,60},{68,100,84,76,68}
    };
    if (c >= 'a' && c <= 'z') memcpy(v,lower[c-'a'],5);
    else if (c >= 'A' && c <= 'Z') memcpy(v, letters[c-'A'], 5);
    else if (c >= '0' && c <= '9') memcpy(v, letters[26+c-'0'], 5);
    else if (c == ':') { v[2]=0x36; }
    else if (c == '.') { v[2]=0x60; }
    else if (c == '-') { v[1]=v[2]=v[3]=0x08; }
    else if (c == '/') { v[0]=0x60; v[1]=0x18; v[2]=0x06; v[3]=0x01; }
    else if (c == '>') { v[1]=0x22; v[2]=0x14; v[3]=0x08; }
    else if (c == '+') { v[0]=v[1]=v[3]=v[4]=0x08; v[2]=0x3e; }
    else if (c == ',') { v[1]=0x50; v[2]=0x30; }
    else if (c == '(') { v[1]=0x1c; v[2]=0x22; v[3]=0x41; }
    else if (c == ')') { v[1]=0x41; v[2]=0x22; v[3]=0x1c; }
    else if (c == '!') { v[2]=0x5f; }
    else if (c == '*') { v[1]=0x14; v[2]=0x08; v[3]=0x14; }
    else if (c == '_') memset(v,0x40,5);
    else if (c == '=') memset(v,0x14,5);
    else if (c != ' ') { v[0]=2; v[1]=1; v[2]=0x51; v[3]=9; v[4]=6; }
}
static void text_at(int x,int y,const char *s,int scale,uint8_t color) {
    if(!s) return;
    for(;*s && x<WIDTH;s++,x+=scale*6) {
        uint8_t v[5];
        glyph(*s,v);
        for(int i=0;i<5;i++) for(int j=0;j<7;j++)
            if(v[i]&(1<<j)) box(x+i*scale,y+j*scale,scale,scale,color);
    }
}
static void row(int y,const char *s) {
    if(y<0 || y>=8) return;
    if(y==0 || y==7) box(0,y==0?0:115,WIDTH,20,STRIP);
    text_at(1,4+16*y,s,2,y==0?MINT:y==7?MUTED:TEXT);
}
static void brand(void) {
    // Antenna, stepped shell and two square eyes.
    box(21,5,4,5,MINT);
    box(14,10,18,13,MINT);
    box(11,13,24,7,MINT);
    box(17,14,4,5,DARK);
    box(25,14,4,5,DARK);
    text_at(43,10,"Pi",2,TEXT);
    text_at(67,10,"x",2,MINT);
    text_at(79,10,"ro",2,TEXT);
}
static void lock_icon(bool open,uint8_t color) {
    int x=180, y=40;
    // Shackle offset to the right when open.
    int a=x+(open?20:8);
    box(a+8,y,12,6,color);
    box(a+4,y+4,6,6,color);
    box(a+18,y+4,6,6,color);
    box(a,y+8,6,14,color);
    box(a+22,y+8,6,open?7:14,color);
    box(x+4,y+20,36,31,SHADE);
    box(x,y+24,44,23,SHADE);
    box(x+4,y+20,36,27,color);
    box(x,y+24,44,19,color);
    box(x+18,y+26,8,8,DARK);
    box(x+20,y+34,4,7,DARK);
}
static void draw_home(bool exists,const char *account,bool armed) {
    memset(screen,0,sizeof(screen));
    brand();
    uint8_t accent=armed?AMBER:MINT;
    if(armed) text_at(167,10,"AGENT",2,AMBER);
    box(12,30,216,1,STRIP);
    text_at(12,44,account?"UNLOCKED":exists?"LOCKED":"SETUP",3,accent);
    text_at(12,78,account?account:exists?"PIN required":"Import seed",2,MUTED);
    lock_icon(account!=NULL,accent);
    box(0,105,240,30,STRIP);
    for(int j=0;j<3;j++) box(12,113+5*j,15,3,MINT);
    text_at(37,113,"Menu",2,TEXT);
    text_at(97,113,"Press any",2,MUTED);
    for(int i=0;i<4;i++) {
        box(216+2*i,113+2*i,4,2,MINT);
        box(216+2*i,125-2*i,4,2,MINT);
    }
}
static void draw_menu(const char *item,unsigned i,bool locked) {
    memset(screen,0,sizeof(screen));
    brand();
    unsigned n=locked?2:3;
    for(unsigned k=0;k<n;k++)
        box(184+16*k,14,12,5,k==(locked && i==2?1:i)?MINT:SHADE);
    box(12,30,216,1,STRIP);
    text_at(12,55,">",3,MINT);
    text_at(39,55,item,3,TEXT);
    box(0,105,240,30,STRIP);
    text_at(6,113,"Top Next",2,MUTED);
    text_at(128,113,"Bottom OK",2,MINT);
}
