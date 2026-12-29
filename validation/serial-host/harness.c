#include "serial_secure.h"
#include "driver/uart.h"
#include "nvs.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <fcntl.h>
#include <unistd.h>

int uart_param_config(int x, const uart_config_t *c) { (void)x; (void)c; return 0; }
int uart_driver_install(int a,int b,int c,int d,void *e,int f) { (void)a;(void)b;(void)c;(void)d;(void)e;(void)f;return 0; }
int uart_write_bytes(int x,const void *p,size_t n) { (void)x; size_t k=fwrite(p,1,n,stdout); fflush(stdout); return (int)k; }
int uart_read_bytes(int x,void *p,size_t n,int t) {
    (void)x;(void)n;(void)t; int c=getchar(); if(c==EOF) exit(0); *(unsigned char *)p=(unsigned char)c;return 1;
}
void esp_fill_random(void *p,size_t n) {
    int fd=open("/dev/urandom",O_RDONLY); if(fd<0) abort();
    size_t off=0; while(off<n) { ssize_t k=read(fd,(char *)p+off,n-off); if(k<=0) abort(); off+=(size_t)k; } close(fd);
}
int nvs_open(const char *a,int b,nvs_handle_t *h) { (void)a; *h=1; return b==NVS_READWRITE ? 0 : -1; }
int nvs_get_blob(nvs_handle_t a,const char *b,void *c,size_t *d) { (void)a;(void)b;(void)c;(void)d;return -1; }
int nvs_set_blob(nvs_handle_t a,const char *b,const void *c,size_t d) { (void)a;(void)b;(void)c;(void)d;return 0; }
int nvs_commit(nvs_handle_t a) { (void)a;return 0; }
void nvs_close(nvs_handle_t a) { (void)a; }
int main(int argc, char **argv) {
    int cli_mode=argc>1 && strcmp(argv[1],"--cli")==0;
    uint8_t key[32], plain[SERIAL_PLAIN_MAX+1];
    memset(key,0xab,sizeof(key));
    if (!serial_secure_init() || !serial_secure_pair(key)) return 1;
    for (;;) {
        size_t n=serial_secure_poll(plain,SERIAL_PLAIN_MAX);
        if (n && cli_mode) {
            plain[n]=0;
            bool generation = strstr((const char *)plain,"\"op\":\"generate-wallet\"") != NULL;
            if (generation && (!strstr((const char *)plain,"\"pc\":") ||
                               !strstr((const char *)plain,"\"curby\":") ||
                               strstr((const char *)plain,"mnemonic"))) return 3;
            const char *reply = generation || strstr((const char *)plain,"\"op\":\"status\"") ||
                strstr((const char *)plain,"\"op\":\"provision\"") ?
                "{\"ok\":true,\"address\":\"0x1111111111111111111111111111111111111111\"}" : "{\"ok\":true}";
            if (!serial_secure_reply((const uint8_t *)reply,strlen(reply))) return 2;
        } else if (n && !serial_secure_reply(plain,n)) return 2;
        secure_wipe(plain,sizeof(plain));
    }
}
