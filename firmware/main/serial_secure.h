#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define SERIAL_PLAIN_MAX 4096
void secure_wipe(void *p, size_t n);
bool serial_secure_init(void);
bool serial_secure_paired(void);
/* Only call from the local physical pairing menu. */
bool serial_secure_pair(const uint8_t psk[32]);
/* Returns one authenticated plaintext message, or zero if none is ready. */
size_t serial_secure_poll(uint8_t *plain, size_t capacity);
bool serial_secure_reply(const uint8_t *plain, size_t length);
bool serial_pair_begin(uint8_t key[32], char code[10]);
void serial_pair_finish(const uint8_t key[32], bool saved);
