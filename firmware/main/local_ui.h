#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

typedef enum { UI_NONE, UI_PAIR, UI_IMPORT, UI_UNLOCK, UI_LOCK } ui_action_t;
bool ui_init(void);
void ui_home(bool exists,const char *account,bool armed);
void ui_status(const char *a, const char *b);
bool ui_menu_requested(void);
ui_action_t ui_poll_menu(bool exists, bool ready);
bool ui_pin(const char *title, uint8_t *pin);
bool ui_import(uint8_t seed[64]);
bool ui_confirm(const char *title, const char *const *lines, size_t count, int64_t lifetime_us);
