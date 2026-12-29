#include "serial_secure.h"
#include <string.h>
#include <stdio.h>
#include <inttypes.h>
#include "driver/uart.h"
#include "esp_random.h"
#include "esp_timer.h"
#include "wally_core.h"
#include "wally_crypto.h"
#include "mbedtls/gcm.h"
#include "mbedtls/md.h"
#include "nvs.h"
#include "freertos/FreeRTOS.h"

static const char h2d[] = "wallet-serial-v1/h2d";
static const char d2h[] = "wallet-serial-v1/d2h";
static const char dev_label[] = "wallet-serial-v1/device";
static const char host_label[] = "wallet-serial-v1/host";
static const char hex[] = "0123456789abcdef";
static uint8_t psk[32], rx_key[32], tx_key[32], host_nonce[32], dev_nonce[32];
static uint8_t cipher[SERIAL_PLAIN_MAX + 16];
static char line[2 * (SERIAL_PLAIN_MAX + 16) + 32];
static size_t line_len;
static uint64_t rx_seq, tx_seq;
static bool paired, challenge, connected, overflow;

void secure_wipe(void *p, size_t n) {
    volatile uint8_t *b = p;
    while (n--) *b++ = 0;
}
static void reset_session(void) {
    connected = challenge = false;
    rx_seq = tx_seq = 0;
    secure_wipe(rx_key, sizeof(rx_key));
    secure_wipe(tx_key, sizeof(tx_key));
    secure_wipe(host_nonce, sizeof(host_nonce));
    secure_wipe(dev_nonce, sizeof(dev_nonce));
}
static int nibble(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    if (c >= 'A' && c <= 'F') return c - 'A' + 10;
    return -1;
}
static bool unhex(const char *s, size_t n, uint8_t *out) {
    if (n & 1) return false;
    for (size_t i = 0; i < n / 2; i++) {
        int a = nibble(s[2*i]), b = nibble(s[2*i+1]);
        if (a < 0 || b < 0) return false;
        out[i] = (uint8_t)(a * 16 + b);
    }
    return true;
}
static void tohex(const uint8_t *src, size_t n, char *out) {
    for (size_t i = 0; i < n; i++) {
        out[2*i] = hex[src[i] >> 4]; out[2*i+1] = hex[src[i] & 15];
    }
}
static bool hmac(const uint8_t *key, size_t kn, const uint8_t *msg, size_t n, uint8_t out[32]) {
    const mbedtls_md_info_t *md = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
    return md && mbedtls_md_hmac(md, key, kn, msg, n, out) == 0;
}
static bool handshake_mac(const char *label, uint8_t out[32]) {
    uint8_t input[96];
    size_t n = strlen(label);
    memcpy(input, label, n);
    memcpy(input+n, host_nonce, 32); memcpy(input+n+32, dev_nonce, 32);
    bool ok = hmac(psk, 32, input, n+64, out);
    secure_wipe(input, sizeof(input));
    return ok;
}
static bool derive_keys(void) {
    uint8_t salt[64], prk[32], info[48];
    memcpy(salt, host_nonce, 32); memcpy(salt+32, dev_nonce, 32);
    bool ok = hmac(salt, 64, psk, 32, prk);
    if (ok) {
        size_t n = strlen(h2d);
        memcpy(info, h2d, n); info[n] = 1;
        ok = hmac(prk, 32, info, n+1, rx_key);
        n = strlen(d2h); memcpy(info, d2h, n); info[n] = 1;
        ok = ok && hmac(prk, 32, info, n+1, tx_key);
    }
    secure_wipe(salt, sizeof(salt)); secure_wipe(prk, sizeof(prk));
    secure_wipe(info, sizeof(info));
    return ok;
}
static void write_uart(const char *p, size_t n) {
    (void)uart_write_bytes(UART_NUM_0, p, n);
}
static void seqbytes(uint64_t seq, uint8_t out[8]) {
    for (int i = 7; i >= 0; i--) { out[i] = (uint8_t)seq; seq >>= 8; }
}
static bool gcm(bool encrypt, const uint8_t key[32], const char *label, uint64_t seq,
                const uint8_t *input, size_t n, uint8_t *out, uint8_t tag[16]) {
    uint8_t iv[12] = {0}, aad[48];
    size_t l = strlen(label);
    seqbytes(seq, iv+4); memcpy(aad, label, l); seqbytes(seq, aad+l);
    mbedtls_gcm_context ctx;
    mbedtls_gcm_init(&ctx);
    int r = mbedtls_gcm_setkey(&ctx, MBEDTLS_CIPHER_ID_AES, key, 256);
    if (!r) {
        r = encrypt ? mbedtls_gcm_crypt_and_tag(&ctx, MBEDTLS_GCM_ENCRYPT, n, iv, sizeof(iv),
                      aad, l+8, input, out, 16, tag)
                    : mbedtls_gcm_auth_decrypt(&ctx, n, iv, sizeof(iv), aad, l+8, tag, 16, input, out);
    }
    mbedtls_gcm_free(&ctx);
    return r == 0;
}
bool serial_secure_init(void) {
    uart_config_t cfg = {.baud_rate=115200, .data_bits=UART_DATA_8_BITS,
        .parity=UART_PARITY_DISABLE, .stop_bits=UART_STOP_BITS_1,
        .flow_ctrl=UART_HW_FLOWCTRL_DISABLE, .source_clk=UART_SCLK_DEFAULT};
    if (uart_param_config(UART_NUM_0, &cfg) != ESP_OK ||
        uart_set_pin(UART_NUM_0, 1, 3, UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE) != ESP_OK ||
        uart_driver_install(UART_NUM_0, 16384, 0, 0, NULL, 0) != ESP_OK) return false;
    nvs_handle_t h;
    size_t size = sizeof(psk);
    if (nvs_open("agent_link", NVS_READONLY, &h) == ESP_OK) {
        paired = nvs_get_blob(h, "psk_v1", psk, &size) == ESP_OK && size == sizeof(psk);
        nvs_close(h);
    }
    if (!paired) secure_wipe(psk, sizeof(psk));
    return true;
}
bool serial_secure_paired(void) { return paired; }
bool serial_secure_pair(const uint8_t key[32]) {
    nvs_handle_t h;
    if (!key || nvs_open("agent_link", NVS_READWRITE, &h) != ESP_OK) return false;
    bool ok = nvs_set_blob(h, "psk_v1", key, 32) == ESP_OK && nvs_commit(h) == ESP_OK;
    nvs_close(h);
    if (ok) { reset_session(); memcpy(psk, key, 32); paired = true; }
    return ok;
}
static size_t process_line(uint8_t *plain, size_t cap) {
    if (!paired) return 0;
    if (line_len == 67 && !memcmp(line, "H1 ", 3)) {
        reset_session();
        if (!unhex(line+3, 64, host_nonce)) return 0;
        esp_fill_random(dev_nonce, 32);
        uint8_t mac[32];
        char reply[134];
        if (!handshake_mac(dev_label, mac)) return 0;
        memcpy(reply, "D1 ", 3); tohex(dev_nonce, 32, reply+3);
        reply[67] = ' '; tohex(mac, 32, reply+68); reply[132] = '\n';
        write_uart(reply, 133);
        secure_wipe(mac, sizeof(mac)); challenge = true;
        return 0;
    }
    if (line_len == 67 && !memcmp(line, "H2 ", 3) && challenge) {
        uint8_t expected[32], supplied[32], diff = 0;
        bool ok = unhex(line+3, 64, supplied) && handshake_mac(host_label, expected);
        if (ok) for (size_t i=0; i<32; i++) diff |= expected[i] ^ supplied[i];
        ok = ok && diff == 0 && derive_keys();
        secure_wipe(expected, sizeof(expected)); secure_wipe(supplied, sizeof(supplied));
        if (!ok) reset_session(); else { connected = true; challenge = false; }
        return 0;
    }
    if (!connected || line_len < 39 || memcmp(line, "E1 ", 3)) return 0;
    size_t pos = 3;
    uint64_t seq = 0;
    if (line[pos] == '0' && line[pos+1] != ' ') goto bad;
    while (pos < line_len && line[pos] >= '0' && line[pos] <= '9') {
        unsigned digit = (unsigned)(line[pos++] - '0');
        if (seq > (UINT64_MAX-digit)/10) goto bad;
        seq = seq*10 + digit;
    }
    if (pos == 3 || pos >= line_len || line[pos++] != ' ' || seq != rx_seq || seq == UINT64_MAX) goto bad;
    size_t chars = line_len-pos;
    if ((chars & 1) || chars < 32 || chars/2 > sizeof(cipher) || chars/2-16 > cap ||
        !unhex(line+pos, chars, cipher)) goto bad;
    size_t n = chars/2-16;
    if (!gcm(false, rx_key, h2d, seq, cipher, n, plain, cipher+n)) goto bad;
    secure_wipe(cipher, sizeof(cipher)); rx_seq++;
    return n;
bad:
    secure_wipe(cipher, sizeof(cipher)); reset_session(); return 0;
}
size_t serial_secure_poll(uint8_t *plain, size_t cap) {
    uint8_t c;
    while (uart_read_bytes(UART_NUM_0, &c, 1, 0) == 1) {
        if (c == '\n') {
            size_t n = 0;
            if (!overflow) n = process_line(plain, cap);
            secure_wipe(line, line_len); line_len = 0; overflow = false;
            if (n) return n;
        } else if (c != '\r') {
            if (line_len < sizeof(line)) line[line_len++] = (char)c;
            else overflow = true;
        }
    }
    return 0;
}
bool serial_secure_reply(const uint8_t *plain, size_t n) {
    if (!connected || !plain || !n || n > SERIAL_PLAIN_MAX || tx_seq == UINT64_MAX) return false;
    uint8_t tag[16];
    if (!gcm(true, tx_key, d2h, tx_seq, plain, n, cipher, tag)) { reset_session(); return false; }
    memcpy(cipher+n, tag, 16);
    int prefix = snprintf(line, sizeof(line), "E1 %" PRIu64 " ", tx_seq);
    if (prefix <= 0 || (size_t)prefix+2*(n+16)+1 > sizeof(line)) { reset_session(); return false; }
    tohex(cipher, n+16, line+prefix);
    line[prefix+2*(n+16)] = '\n';
    write_uart(line, prefix+2*(n+16)+1);
    secure_wipe(line, prefix+2*(n+16)+1); secure_wipe(cipher, sizeof(cipher));
    tx_seq++;
    return true;
}

// P1 commits to the host public key before the device reveals its own.
// Only the physical menu enters this exchange. No PIN or PSK crosses USB.
static bool pair_read(const char *prefix, uint8_t *bytes, size_t n, int seconds) {
    char frame[72];
    int64_t deadline=esp_timer_get_time()+(int64_t)seconds*1000000;
    size_t used=0;
    while(esp_timer_get_time()<deadline) {
        char c;
        if(uart_read_bytes(UART_NUM_0,&c,1,pdMS_TO_TICKS(50))!=1) continue;
        if(c=='\n') {
            if(used==3+2*n && !memcmp(frame,prefix,3) && unhex(frame+3,n*2,bytes)) return true;
            used=0;
        } else if(used<sizeof(frame)) frame[used++]=c;
    }
    return false;
}
static void pair_send(const char *prefix,const uint8_t *data,size_t n) {
    char frame[70];
    memcpy(frame,prefix,3);
    tohex(data,n,frame+3);
    frame[3+2*n]='\n';
    write_uart(frame,4+2*n);
}
bool serial_pair_begin(uint8_t key[32], char code[10]) {
    uint8_t priv[32],commit[32],hash[32],pub[33],peer[33],shared[32];
    uint8_t transcript[66];
    bool ok=false;
    reset_session();
    line_len=0; overflow=false;
    uart_flush_input(UART_NUM_0);
    if(!pair_read("P1 ",commit,32,120)) goto done;
    esp_fill_random(priv,sizeof(priv));
    if(wally_ec_public_key_from_private_key(priv,32,pub,33)!=WALLY_OK) goto done;
    pair_send("P2 ",pub,33);
    if(!pair_read("P3 ",peer,33,10) || wally_sha256(peer,33,hash,32)!=WALLY_OK ||
       memcmp(hash,commit,32) || wally_ecdh(peer,33,priv,32,shared,32)!=WALLY_OK) goto done;
    memcpy(transcript,peer,33);
    memcpy(transcript+33,pub,33);
    if(!hmac(shared,32,transcript,sizeof(transcript),key) ||
       !hmac(key,32,(const uint8_t*)"BotWallet/check/v1",18,hash)) goto done;
    tohex(hash,2,code);
    code[4]='-';
    tohex(hash+2,2,code+5);
    code[9]=0;
    ok=true;
done:
    secure_wipe(hash,sizeof(hash));
    secure_wipe(priv,sizeof(priv));
    secure_wipe(shared,sizeof(shared));
    return ok;
}
void serial_pair_finish(const uint8_t key[32],bool saved) {
    uint8_t proof[32];
    if(saved && hmac(key,32,(const uint8_t*)"BotWallet/saved/v1",18,proof))
        pair_send("P4 ",proof,32);
    else write_uart("P4 CANCEL\n",10);
    secure_wipe(proof,sizeof(proof));
}
