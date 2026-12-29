#include "local_ui.h"
#include "word_picker.h"
#include "serial_secure.h"
#include "wallet_vault.h"
#include "driver/gpio.h"
#include "driver/spi_master.h"
#include "esp_timer.h"
#include "esp_random.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "wally_bip39.h"
#include "wally_core.h"
#include <ctype.h>
#include <stdio.h>
#include <string.h>

enum { NEXT=35, OK=0, DC=16, RESET=23, LIGHT=4 };
static spi_device_handle_t lcd;
#include "display.inc"
static void delay_ms(unsigned n) { vTaskDelay(pdMS_TO_TICKS(n)); }
static bool transfer(int data,const void *p,size_t size) {
    spi_transaction_t t={.length=size*8,.tx_buffer=p};
    return gpio_set_level(DC,data)==ESP_OK && spi_device_polling_transmit(lcd,&t)==ESP_OK;
}
static bool command(uint8_t op,const uint8_t *args,size_t n) {
    return transfer(0,&op,1) && (!n || transfer(1,args,n));
}
static bool flush(void) {
    // MADCTL MV|MX, visible area 240x135 within 320x240 controller RAM.
    const uint8_t x[]={0,40,1,23},y[]={0,53,0,187};
    static uint16_t pixels[240*5];
    bool ok=command(0x2a,x,4) && command(0x2b,y,4) && command(0x2c,NULL,0);
    for(int i=0;ok && i<135;i++) {
        for(int j=0;j<WIDTH;j++) {
            uint16_t rgb=pixel_at(j,i);
            pixels[(i%5)*WIDTH+j]=(rgb<<8)|(rgb>>8);
        }
        if(i%5==4) ok=transfer(1,pixels,sizeof(pixels));
    }
    secure_wipe(pixels,sizeof(pixels));
    secure_wipe(screen,sizeof(screen));
    return ok;
}
bool ui_init(void) {
    gpio_config_t out={.pin_bit_mask=(1ULL<<DC)|(1ULL<<LIGHT)|(1ULL<<RESET),.mode=GPIO_MODE_OUTPUT};
    gpio_config_t in={.pin_bit_mask=(1ULL<<NEXT)|(1ULL<<OK),.mode=GPIO_MODE_INPUT};
    spi_bus_config_t bus={.mosi_io_num=19,.miso_io_num=-1,.sclk_io_num=18,.quadwp_io_num=-1,.quadhd_io_num=-1};
    spi_device_interface_config_t dev={.clock_speed_hz=26000000,.spics_io_num=5,.queue_size=1};
    if(gpio_config(&out)!=ESP_OK || gpio_config(&in)!=ESP_OK || gpio_pullup_en(OK)!=ESP_OK ||
       spi_bus_initialize(SPI2_HOST,&bus,SPI_DMA_CH_AUTO)!=ESP_OK ||
       spi_bus_add_device(SPI2_HOST,&dev,&lcd)!=ESP_OK) return false;
    gpio_set_level(RESET,0); delay_ms(20);
    gpio_set_level(RESET,1); delay_ms(150);
    if(!command(0x11,NULL,0)) return false;
    delay_ms(150);
    uint8_t fmt=0x55,rotation=0x60;
    return command(0x3a,&fmt,1) && command(0x36,&rotation,1) &&
           command(0x21,NULL,0) && command(0x29,NULL,0) && flush() && gpio_set_level(LIGHT,1)==ESP_OK;
}
void ui_home(bool exists,const char *account,bool armed) {
    draw_home(exists,account,armed);
    flush();
}
void ui_status(const char *a,const char *b) {
    row(0,"PIXRO"); row(3,a); row(5,b); row(7,"T-DISPLAY");
    flush();
}

typedef enum { CANCEL, ADVANCE, SELECT, HOLD, BACK } event_t;
static int pressed(void) { return !gpio_get_level(NEXT) + 2*(!gpio_get_level(OK)); }
static event_t button(int64_t deadline) {
    while(esp_timer_get_time()<deadline) {
        int key=pressed();
        delay_ms(25);
        if(!key || key!=pressed()) continue;
        int64_t start=esp_timer_get_time();
        while(pressed()) {
            if(esp_timer_get_time()>=deadline) return CANCEL;
            if(pressed()!=key) key=3;
            delay_ms(10);
        }
        bool held=esp_timer_get_time()-start>=800000;
        delay_ms(30);
        if(key==3 || esp_timer_get_time()>=deadline) return CANCEL;
        return key==1 ? (held?BACK:ADVANCE) : (held?HOLD:SELECT);
    }
    return CANCEL;
}
static event_t input(void) { return button(esp_timer_get_time()+90000000); }
bool ui_menu_requested(void) {
    return pressed() && button(esp_timer_get_time()+3000000)!=CANCEL;
}
ui_action_t ui_poll_menu(bool exists,bool ready) {
    const char *items[]={ready?"LOCK":exists?"UNLOCK":"IMPORT SEED","PAIR USB","EXIT"};
    unsigned i=0;
    for(;;) {
        draw_menu(items[i],i,exists && !ready);
        if(!flush()) return UI_NONE;
        event_t e=input();
        if(e==SELECT) return i==2?UI_NONE:i==1?UI_PAIR:ready?UI_LOCK:exists?UI_UNLOCK:UI_IMPORT;
        if(e!=ADVANCE) return UI_NONE;
        i=(i+1)%3;
        if(i==1 && exists && !ready) i++;
    }
}
bool ui_confirm(const char *title, const char *const *lines, size_t count, int64_t life) {
    if (!lcd || !lines || !count || life<=0) return false;
    /* Split each line without truncation into 20-character chunks. */
    size_t chunks=0;
    for (size_t i=0;i<count;i++) {
        size_t n=strlen(lines[i]); chunks += n ? (n+19)/20 : 1;
    }
    size_t pages=(chunks+4)/5, page=0;
    int64_t deadline=esp_timer_get_time()+life;
    while (esp_timer_get_time()<deadline) {
        memset(screen,0,sizeof(screen)); row(0,title);
        size_t index=0; int y=1;
        for (size_t i=0;i<count && y<=5;i++) {
            size_t n=strlen(lines[i]), k=n ? (n+19)/20 : 1;
            for (size_t j=0;j<k && y<=5;j++,index++) {
                if (index < page*5) continue;
                char part[21]={0}; size_t off=j*20, take=n>off ? n-off : 0;
                if (take>20) take=20;
                memcpy(part,lines[i]+off,take); row(y++,part); secure_wipe(part,sizeof(part));
            }
        }
        char footer[40]; snprintf(footer,sizeof(footer),"%u/%u Top: Cancel",(unsigned)(page+1),(unsigned)pages);
        row(6,footer);
        bool last=page+1==pages;
        row(7,last?"Hold Bottom 1s":"Bottom: Next");
        if(!flush()) return false;
        // Do not accept a press that started before the review was visible.
        if(pressed()) return false;
        event_t e=button(deadline);
        if(last) return e==HOLD;
        if(e!=SELECT) return false;
        ++page;
    }
    return false;
}

#include "wallet_input.inc"
