#pragma once
#include <stddef.h>
#include <stdint.h>
typedef struct { int baud_rate, data_bits, parity, stop_bits, flow_ctrl, source_clk; } uart_config_t;
enum { UART_NUM_0, UART_DATA_8_BITS, UART_PARITY_DISABLE, UART_STOP_BITS_1, UART_HW_FLOWCTRL_DISABLE, UART_SCLK_DEFAULT };
#define ESP_OK 0
int uart_param_config(int, const uart_config_t *);
int uart_driver_install(int, int, int, int, void *, int);
int uart_write_bytes(int, const void *, size_t);
int uart_read_bytes(int, void *, size_t, int);
#define UART_PIN_NO_CHANGE (-1)
static inline int uart_set_pin(int port,int tx,int rx,int rts,int cts) {
    return port == UART_NUM_0 && tx == 1 && rx == 3 && rts == -1 && cts == -1 ? ESP_OK : -1;
}
