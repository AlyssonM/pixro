#include <stdio.h>
#include <string.h>
#include <inttypes.h>
#include <stdlib.h>
#include <stddef.h>
#include <time.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "esp_timer.h"
#include "bootloader_random.h"
#include "nvs_flash.h"
#include "security_profile.h"
#include "cJSON.h"
#include "wally_bip39.h"
#include "wally_core.h"
#include "wallet_vault.h"
#include "wallet_session_signer.h"
#include "agent_policy.h"
#include "agent_session.h"
#include "serial_secure.h"
#include "local_ui.h"
#include "idle.h"
#include "review.h"
#include "esp_random.h"

static uint8_t provision_address[20];
static int64_t clock_anchor_us;
static uint64_t clock_anchor_sec;
static char request_buf[SERIAL_PLAIN_MAX+1], response_buf[SERIAL_PLAIN_MAX];
static uint8_t personal_msg_buf[EVM_PERSONAL_MSG_MAX];

static void hexstr(const uint8_t *p,size_t n,char *s) {
    static const char h[]="0123456789abcdef";
    for(size_t i=0;i<n;i++) { s[2*i]=h[p[i]>>4]; s[2*i+1]=h[p[i]&15]; }
    s[2*n]=0;
}
static int nib(char c) {
    if(c>='0'&&c<='9') return c-'0';
    if(c>='a'&&c<='f') return c-'a'+10;
    if(c>='A'&&c<='F') return c-'A'+10;
    return -1;
}
static bool read_address(const cJSON *obj,const char *key,uint8_t out[20]) {
    const cJSON *v=cJSON_GetObjectItemCaseSensitive(obj,key);
    if(!v) return true;
    const char *s=cJSON_GetStringValue(v);
    if(!s||strlen(s)!=42||s[0]!='0'||s[1]!='x') return false;
    for(int i=0;i<20;i++) {
        int a=nib(s[2+2*i]),b=nib(s[3+2*i]); if(a<0||b<0) return false;
        out[i]=(uint8_t)(a*16+b);
    }
    return true;
}
static bool read_u64(const cJSON *obj,const char *key,uint64_t *out,bool required) {
    const cJSON *v=cJSON_GetObjectItemCaseSensitive(obj,key);
    if(!v) return !required;
    const char *s=cJSON_GetStringValue(v);
    if(!s||!*s||(s[0]=='0'&&s[1])) return false;
    uint64_t x=0;
    while(*s) { if(*s<'0'||*s>'9'||x>(UINT64_MAX-(unsigned)(*s-'0'))/10) return false;
        x=x*10+(unsigned)(*s++-'0'); }
    *out=x; return true;
}
static bool read_i32(const cJSON *obj,const char *key,int32_t *out) {
    const cJSON *v=cJSON_GetObjectItemCaseSensitive(obj,key);
    if(!v) return true;
    if(!cJSON_IsNumber(v)||v->valuedouble < INT32_MIN||v->valuedouble>INT32_MAX ||
        (double)(int32_t)v->valuedouble!=v->valuedouble) return false;
    *out=(int32_t)v->valuedouble; return true;
}
static const char *ops[]={"native_transfer","erc20_transfer","approve","aave_supply","aave_withdraw",
    "uni_swap","uni_mint","uni_increase","uni_decrease","uni_collect","aave_borrow","aave_repay",
    "weth_wrap","weth_unwrap","across_deposit","across_deposit_native","uni_burn"};
static bool parse_tx(const cJSON *j,ap_request_t *r) {
    const char *op=cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(j,"op"));
    int found=-1;
    for(int i=0;i<(int)(sizeof(ops)/sizeof(ops[0]));i++) if(op&&!strcmp(op,ops[i])) found=i;
    if(found<0) return false;
    r->op=(ap_op_t)found;
    uint64_t fee=0;
    const cJSON *f=cJSON_GetObjectItemCaseSensitive(j,"fee");
    if(f) {
        if(!cJSON_IsNumber(f)||f->valuedouble<0||f->valuedouble>UINT32_MAX||
           (double)(uint32_t)f->valuedouble!=f->valuedouble) return false;
        fee=(uint32_t)f->valuedouble;
    }
    r->fee=(uint32_t)fee;
    return read_u64(j,"chain_id",&r->chain_id,true)&&read_u64(j,"nonce",&r->nonce,true)&&
      read_u64(j,"gas_limit",&r->gas_limit,true)&&read_u64(j,"max_fee_per_gas",&r->max_fee_per_gas,true)&&
      read_u64(j,"max_priority_fee_per_gas",&r->max_priority_fee_per_gas,true)&&
      read_address(j,"token",r->token)&&read_address(j,"token_out",r->token_out)&&read_address(j,"recipient",r->recipient)&&
      read_u64(j,"amount",&r->amount,false)&&read_u64(j,"amount2",&r->amount2,false)&&
      read_u64(j,"min_amount",&r->min_amount,false)&&read_u64(j,"min_amount2",&r->min_amount2,false)&&
      read_u64(j,"position_id",&r->position_id,false)&&read_u64(j,"liquidity",&r->liquidity,false)&&
      read_u64(j,"deadline",&r->deadline,false)&&read_u64(j,"dest_chain_id",&r->dest_chain_id,false)&&
      read_u64(j,"quote_timestamp",&r->quote_timestamp,false)&&
      read_i32(j,"tick_lower",&r->tick_lower)&&read_i32(j,"tick_upper",&r->tick_upper);
}
static bool provision_confirm(int64_t life) {
    char addr[43]="0x"; hexstr(provision_address,20,addr+2);
    const char *review[]={"IMPORT WALLET","Verify address",addr};
    if(!ui_confirm("PROVISION",review,3,life)) return false;
    ui_status("SAVING WALLET","PLEASE WAIT");
    return true;
}
static void send_error(const char *error) {
    int n=snprintf(response_buf,sizeof(response_buf),"{\"ok\":false,\"error\":\"%s\"}",error);
    if(n>0) serial_secure_reply((uint8_t*)response_buf,(size_t)n);
}
static void send_address(const uint8_t address[20]) {
    char a[43]="0x"; hexstr(address,20,a+2);
    int n=snprintf(response_buf,sizeof(response_buf),"{\"ok\":true,\"address\":\"%s\"}",a);
    if(n>0) serial_secure_reply((uint8_t*)response_buf,(size_t)n);
}
static uint64_t current_time(void) {
    if(!clock_anchor_sec) return 0;
    return clock_anchor_sec+(uint64_t)(esp_timer_get_time()-clock_anchor_us)/1000000;
}
static int64_t unlock_until;
static void record_approval(bool manual) {
    unlock_until=renew_idle(unlock_until,esp_timer_get_time(),manual);
}
static bool session_open(int64_t now) {
    return now<unlock_until || agent_session_active(now);
}
static void lock_all(void);
static bool still_authorized(bool autonomous) {
    int64_t now=esp_timer_get_time();
    if(wallet_vault_session_ready() && (autonomous ? agent_session_active(now) : now<unlock_until)) return true;
    lock_all();
    send_error("locked");
    return false;
}
static void transact(const cJSON *j) {
    ap_request_t r={0}; ap_tx_t tx={0}; uint8_t address[20];
    uint64_t block_time=0, now=current_time();
    if(!read_u64(j,"block_time",&block_time,false) ||
       (block_time && (!now || (block_time>now ? block_time-now : now-block_time)>120))) {
        send_error("time_rejected"); return;
    }
    if(!wallet_vault_session_address(address)||!parse_tx(j,&r)||
       !ap_build(&r,address,now,&tx)) { send_error("policy_rejected"); return; }
    const cJSON *av=cJSON_GetObjectItemCaseSensitive(j,"autonomous");
    if(av&&!cJSON_IsBool(av)) { send_error("invalid_request"); return; }
    bool autonomous=cJSON_IsTrue(av);
    if(autonomous) {
        const char *op=ops[r.op];
        if(r.op==AP_APPROVE) {
            /* fee 1 = Aave Pool (aave_approve); fee 2/3 = Uniswap NFPM/SwapRouter02 (uni_approve). */
            if(r.fee==1) op="aave_approve";
            else if(r.fee==2||r.fee==3) op="uni_approve";
            else { send_error("autonomy_rejected"); return; }
        }
        const char *asset="USDC";
        static const uint8_t link[20]={0x81,0x0d,0x46,0xf9,0xa9,0x02,0x7e,0x28,0xf9,0xb0,0x1f,0x75,0xe2,0xbd,0xde,0x83,0x9d,0xa6,0x11,0x15};
        static const uint8_t weth[20]={0xff,0xf9,0x97,0x67,0x82,0xd4,0x6c,0xc0,0x56,0x30,0xd1,0xf6,0xeb,0xab,0x18,0xb2,0x32,0x4d,0x6b,0x14};
        static const uint8_t bsc_usdt[20]={0x55,0xd3,0x98,0x32,0x6f,0x99,0x05,0x9f,0xf7,0x75,0x48,0x52,0x46,0x99,0x90,0x27,0xb3,0x19,0x79,0x55};
        if(r.op==AP_AAVE_REPAY || (r.chain_id==84532 && !memcmp(r.token,link,20))) asset="LINK";
        else if(r.op==AP_WETH_WRAP || r.op==AP_WETH_UNWRAP || (r.chain_id==11155111 && !memcmp(r.token,weth,20))) asset="WETH";
        else if(r.chain_id==56 && !memcmp(r.token,bsc_usdt,20)) asset="USDT";
        bool allowed=r.op==AP_AAVE_SUPPLY||r.op==AP_AAVE_WITHDRAW||r.op==AP_APPROVE||r.op==AP_AAVE_REPAY||
            r.op==AP_UNI_SWAP||r.op==AP_UNI_MINT||r.op==AP_UNI_INCREASE||r.op==AP_UNI_DECREASE||r.op==AP_UNI_COLLECT||r.op==AP_UNI_BURN||
            r.op==AP_WETH_WRAP||r.op==AP_WETH_UNWRAP;
        if(r.op==AP_AAVE_BORROW || r.op==AP_ACROSS_DEPOSIT || r.op==AP_ACROSS_DEPOSIT_NATIVE || r.chain_id==4663 || !allowed) {
            send_error("autonomy_rejected"); return;
        }
        bool charged;
        if(r.op==AP_UNI_MINT || r.op==AP_UNI_INCREASE) {
            charged=agent_session_charge_pair(esp_timer_get_time(),r.chain_id,ops[r.op],r.amount,r.amount2,r.nonce,r.gas_limit,r.max_fee_per_gas);
        } else {
            charged=agent_session_charge(esp_timer_get_time(),r.chain_id,op,asset,r.amount,r.nonce,r.gas_limit,r.max_fee_per_gas);
        }
        if(!charged) { send_error("autonomy_rejected"); return; }
    }
    char chain[32],nonce[32],gas[32],fee[32],priority[32],value[32];
    snprintf(chain,sizeof(chain),"%" PRIu64,r.chain_id); snprintf(nonce,sizeof(nonce),"%" PRIu64,r.nonce);
    snprintf(gas,sizeof(gas),"%" PRIu64,r.gas_limit); snprintf(fee,sizeof(fee),"%" PRIu64,r.max_fee_per_gas);
    snprintf(priority,sizeof(priority),"%" PRIu64,r.max_priority_fee_per_gas); snprintf(value,sizeof(value),"%" PRIu64,tx.value);
    evm1559_call_t call={.chain_id=chain,.nonce=nonce,.max_priority_fee_per_gas=priority,.max_fee_per_gas=fee,
        .gas_limit=gas,.contract=tx.to,.value_atomic=value,.calldata=tx.data,.calldata_length=tx.data_len};
    static evm1559_prepared_t prepared;
    if(evm1559_prepare_call(&call,&prepared)!=EVM1559_OK) { send_error("prepare_failed"); return; }
    if (!autonomous && !review_transaction(&r,&tx,address)) {
        send_error("approval_rejected"); return;
    }
    uint8_t raw[EVM1559_MAX_RAW_TX_SIZE],digest[32],hash[32]; size_t rawlen=0;
    memcpy(digest,prepared.review_digest,32);
    if(!still_authorized(autonomous)) return;
    if(evm1559_sign_prepared(&prepared,digest,companion_wallet_signer_backend(),raw,sizeof(raw),&rawlen)!=EVM1559_OK) {
        send_error("sign_failed"); return;
    }
    record_approval(!autonomous);
    evm1559_keccak256(raw,rawlen,hash);
    char a[43]="0x",h[67]="0x",rawhex[2*EVM1559_MAX_RAW_TX_SIZE+3]="0x";
    hexstr(address,20,a+2); hexstr(hash,32,h+2); hexstr(raw,rawlen,rawhex+2);
    int n=snprintf(response_buf,sizeof(response_buf),"{\"ok\":true,\"address\":\"%s\",\"raw_tx\":\"%s\",\"tx_hash\":\"%s\"}",a,rawhex,h);
    if(n>0&&(size_t)n<sizeof(response_buf)) serial_secure_reply((uint8_t*)response_buf,n);
}



static void lock_all(void) {
    unlock_until=0;
    agent_session_disarm();
    wallet_vault_lock();
}

static void home(void) {
    uint8_t address[20];
    if(!wallet_vault_session_address(address)) {
        ui_home(wallet_vault_is_provisioned(),NULL,false);
        return;
    }
    char label[16];
    snprintf(label,sizeof(label),"0x%02x%02x...%02x%02x",
             address[0],address[1],address[18],address[19]);
    ui_home(true,label,agent_session_active(esp_timer_get_time()));
}

static void local_action(void) {
    if(unlock_until && esp_timer_get_time()>=unlock_until) lock_all();
    bool ready = wallet_vault_session_ready();
    bool exists = wallet_vault_is_provisioned();
    ui_action_t action = ui_poll_menu(exists,ready);
    if(action==UI_NONE) { home(); return; }
    lock_all();
    uint8_t pin[WALLET_PIN_SIZE]={0}, check[WALLET_PIN_SIZE]={0}, seed[64]={0};
    const wallet_vault_signer_ops_t *signer=companion_wallet_signer_ops();
    if(action==UI_PAIR && (!exists || ready)) {
        ui_status("PAIR USB","WAITING FOR PC");
        uint8_t key[32]={0};
        char code[10]={0};
        bool saved=false;
        if(serial_pair_begin(key,code)) {
            const char *lines[]={"Compare with PC",code,"Only if identical","Replace USB key"};
            saved=ui_confirm("PAIR USB",lines,4,120000000) && serial_secure_pair(key);
            serial_pair_finish(key,saved);
        }
        secure_wipe(key,sizeof(key));
        secure_wipe(code,sizeof(code));
        ui_status(saved?"PAIRED":"PAIR CANCELLED","WALLET LOCKED");
    } else if(action==UI_IMPORT && !exists) {
        if(!ui_import(seed) || !ui_pin("SET PIN",pin) || !ui_pin("REPEAT PIN",check)) goto done;
        if(memcmp(pin,check,sizeof(pin))) { ui_status("PIN MISMATCH","NOT SAVED"); goto done; }
        bool ok=signer->activate_seed(signer->context,seed,sizeof(seed),provision_address);
        signer->lock(signer->context);
        if(ok) ok=wallet_vault_provision_seed_pin(pin,sizeof(pin),seed,provision_confirm,120000000);
        ui_status(ok?"SAVED - LOCKED":"NOT SAVED",ok?"UNLOCK WITH PIN":"TRY AGAIN");
    } else if(action==UI_UNLOCK && exists && ui_pin("UNLOCK",pin)) {
        ui_status("CHECKING PIN","PLEASE WAIT");
        if(!wallet_vault_unlock_pin(pin,sizeof(pin),signer)) ui_status("UNLOCK FAILED","LOCKED");
        else unlock_until=esp_timer_get_time()+IDLE_US;
    }
done:
    secure_wipe(pin,sizeof(pin));
    secure_wipe(check,sizeof(check));
    secure_wipe(seed,sizeof(seed));
    secure_wipe(provision_address,sizeof(provision_address));
    vTaskDelay(pdMS_TO_TICKS(1600));
    home();
}

static bool policy_field_present(const cJSON *j) {
    static const char *keys[]={"chains","ops","duration_s","max_sigs","usdc_op","usdc_total","weth_op","weth_total","gas_wei"};
    for(size_t i=0;i<sizeof(keys)/sizeof(keys[0]);i++) if(cJSON_GetObjectItemCaseSensitive(j,keys[i])) return true;
    return false;
}
static bool parse_csv_ops(const char *s, uint32_t *ops_out) {
    uint32_t bits=0;
    if(!s||!*s) return false;
    while(*s) {
        const char *start=s;
        while(*s && *s!=',') s++;
        size_t n=(size_t)(s-start);
        unsigned bit=0;
        if(n==12 && !strncmp(start,"aave_approve",12)) bit=AGENT_OP_AAVE_APPROVE;
        else if(n==11 && !strncmp(start,"aave_supply",11)) bit=AGENT_OP_AAVE_SUPPLY;
        else if(n==13 && !strncmp(start,"aave_withdraw",13)) bit=AGENT_OP_AAVE_WITHDRAW;
        else if(n==10 && !strncmp(start,"aave_repay",10)) bit=AGENT_OP_AAVE_REPAY;
        else if(n==8 && !strncmp(start,"uni_swap",8)) bit=AGENT_OP_UNI_SWAP;
        else if(n==8 && !strncmp(start,"uni_mint",8)) bit=AGENT_OP_UNI_MINT;
        else if(n==12 && !strncmp(start,"uni_increase",12)) bit=AGENT_OP_UNI_INCREASE;
        else if(n==12 && !strncmp(start,"uni_decrease",12)) bit=AGENT_OP_UNI_DECREASE;
        else if(n==11 && !strncmp(start,"uni_collect",11)) bit=AGENT_OP_UNI_COLLECT;
        else if(n==9 && !strncmp(start,"weth_wrap",9)) bit=AGENT_OP_WETH_WRAP;
        else if(n==11 && !strncmp(start,"weth_unwrap",11)) bit=AGENT_OP_WETH_UNWRAP;
        else if(n==11 && !strncmp(start,"uni_approve",11)) bit=AGENT_OP_UNI_APPROVE;
        else return false;
        if(bits & bit) return false;
        bits |= bit;
        if(*s==',') { s++; if(!*s) return false; }
    }
    *ops_out=bits;
    return bits!=0;
}
static bool parse_csv_chains(const char *s, uint32_t *chains_out) {
    uint32_t bits=0;
    if(!s||!*s) return false;
    while(*s) {
        const char *start=s;
        while(*s && *s!=',') s++;
        size_t n=(size_t)(s-start);
        unsigned bit=0;
        if(n==5 && !strncmp(start,"84532",5)) bit=AGENT_CHAIN_BASE;
        else if(n==8 && !strncmp(start,"11155111",8)) bit=AGENT_CHAIN_ETH;
        else if(n==4 && !strncmp(start,"8453",4)) bit=AGENT_CHAIN_BASE_MAINNET;
        else if(n==5 && !strncmp(start,"42161",5)) bit=AGENT_CHAIN_ARBITRUM;
        else if(n==2 && !strncmp(start,"56",2)) bit=AGENT_CHAIN_BSC;
        else if(n==3 && !strncmp(start,"137",3)) bit=AGENT_CHAIN_POLYGON;
        else return false;
        if(bits & bit) return false;
        bits |= bit;
        if(*s==',') { s++; if(!*s) return false; }
    }
    *chains_out=bits;
    return bits!=0;
}
static bool optional_u64(const cJSON *j,const char *key,uint64_t *out) {
    if(!cJSON_GetObjectItemCaseSensitive(j,key)) return true;
    return read_u64(j,key,out,true);
}
static void format_units(char *out,size_t n,uint64_t value,unsigned decimals,const char *symbol) {
    uint64_t divisor=1;
    for(unsigned i=0;i<decimals;i++) divisor*=10;
    uint64_t whole=value/divisor, frac=value%divisor;
    if(!frac) { snprintf(out,n,"%llu %s",(unsigned long long)whole,symbol); return; }
    char fraction[24];
    snprintf(fraction,sizeof(fraction),"%0*llu",(int)decimals,(unsigned long long)frac);
    size_t len=strlen(fraction);
    while(len && fraction[len-1]=='0') fraction[--len]=0;
    snprintf(out,n,"%llu.%s %s",(unsigned long long)whole,fraction,symbol);
}
static bool parse_arm_config(const cJSON *j, agent_grant_config_t *config) {
    agent_session_default_config(config);
    if(!policy_field_present(j)) return true;
    const cJSON *chains=cJSON_GetObjectItemCaseSensitive(j,"chains");
    const cJSON *opsj=cJSON_GetObjectItemCaseSensitive(j,"ops");
    if(chains) {
        const char *s=cJSON_GetStringValue(chains);
        if(!parse_csv_chains(s,&config->chains)) return false;
    }
    if(opsj) {
        const char *s=cJSON_GetStringValue(opsj);
        if(!parse_csv_ops(s,&config->ops)) return false;
    }
    uint64_t duration=config->duration_s, sigs=config->max_sigs;
    if(!optional_u64(j,"duration_s",&duration) || !optional_u64(j,"max_sigs",&sigs)) return false;
    if(duration>UINT32_MAX || sigs>UINT32_MAX) return false;
    config->duration_s=(uint32_t)duration;
    config->max_sigs=(uint32_t)sigs;
    if(!optional_u64(j,"usdc_op",&config->usdc_op) || !optional_u64(j,"usdc_total",&config->usdc_total) ||
       !optional_u64(j,"weth_op",&config->weth_op) || !optional_u64(j,"weth_total",&config->weth_total) ||
       !optional_u64(j,"gas_wei",&config->gas_wei)) return false;
    return agent_session_config_valid(config);
}

static bool read_hex_bytes(const cJSON *obj,const char *key,uint8_t *out,size_t max_len,size_t *out_len,bool required) {
    const cJSON *v=cJSON_GetObjectItemCaseSensitive(obj,key);
    if(!v) return !required;
    const char *s=cJSON_GetStringValue(v);
    if(!s||s[0]!='0'||s[1]!='x') return false;
    size_t hex_len=strlen(s+2);
    if((hex_len&1)||hex_len/2>max_len) return false;
    for(size_t i=0;i<hex_len/2;i++) {
        int a=nib(s[2+2*i]),b=nib(s[3+2*i]);
        if(a<0||b<0) return false;
        out[i]=(uint8_t)(a*16+b);
    }
    if(out_len) *out_len=hex_len/2;
    return true;
}
static void send_signature(const uint8_t address[20],const uint8_t sig[65],const uint8_t digest[32]) {
    char a[43]="0x",s[133]="0x",d[67]="0x";
    hexstr(address,20,a+2); hexstr(sig,65,s+2); hexstr(digest,32,d+2);
    int n=snprintf(response_buf,sizeof(response_buf),"{\"ok\":true,\"address\":\"%s\",\"signature\":\"%s\",\"digest\":\"%s\"}",a,s,d);
    if(n>0&&(size_t)n<sizeof(response_buf)) serial_secure_reply((uint8_t*)response_buf,(size_t)n);
}
static void handle_personal_sign(const cJSON *j) {
    uint8_t address[20],digest[32],sig[65];
    size_t msg_len=0;
    if(!wallet_vault_session_address(address)) { send_error("locked"); return; }
    const cJSON *av=cJSON_GetObjectItemCaseSensitive(j,"autonomous");
    if(av && !cJSON_IsBool(av)) { send_error("invalid_request"); return; }
    if(cJSON_IsTrue(av)) { send_error("autonomy_rejected"); return; }
    if(!read_hex_bytes(j,"message_hex",personal_msg_buf,sizeof(personal_msg_buf),&msg_len,true)) {
        secure_wipe(personal_msg_buf,sizeof(personal_msg_buf));
        send_error("invalid_request"); return;
    }
    if(!evm_personal_sign_digest(personal_msg_buf,msg_len,digest)) {
        secure_wipe(personal_msg_buf,sizeof(personal_msg_buf));
        send_error("digest_failed"); return;
    }
    bool approved=review_personal_message(personal_msg_buf,msg_len,digest);
    secure_wipe(personal_msg_buf,sizeof(personal_msg_buf));
    if(!approved) { send_error("approval_rejected"); return; }
    if(!still_authorized(false)) return;
    if(evm1559_sign_digest_eth(digest,companion_wallet_signer_backend(),sig)!=EVM1559_OK) {
        send_error("sign_failed"); return;
    }
    record_approval(true);
    send_signature(address,sig,digest);
    secure_wipe(sig,sizeof(sig));
}
static void handle_request(const cJSON *j) {
    const char *op=cJSON_GetStringValue(cJSON_GetObjectItemCaseSensitive(j,"op"));
    if(!op) { send_error("invalid_request"); return; }
    if(!strcmp(op,"menu")) {
        serial_secure_reply((const uint8_t*)"{\"ok\":true}",11);
        vTaskDelay(pdMS_TO_TICKS(150));
        local_action();
        return;
    }
    if(!strcmp(op,"status")) {
        uint8_t a[20]; if(wallet_vault_session_address(a)) send_address(a);
        else send_error("locked");
        return;
    }
    if(!strcmp(op,"provision") || !strcmp(op,"generate-wallet")) {
        send_error("local_setup_only"); return;
    }
    if(!strcmp(op,"disarm")) {
        agent_session_disarm();
        if(esp_timer_get_time()>=unlock_until) lock_all();
        serial_secure_reply((const uint8_t*)"{\"ok\":true}",11);
        return;
    }
    if(!strcmp(op,"lock")) { lock_all(); serial_secure_reply((const uint8_t*)"{\"ok\":true}",11); return; }
    if(!strcmp(op,"arm")) {
        agent_grant_config_t config;
        char chains[160], opsline[128], limits[48], usdc_op[36], usdc_total[36], weth_op[40], weth_total[40], gas[48];
        const char *lines[16];
        size_t nlines=0;
        if(!wallet_vault_session_ready()) { send_error("locked"); return; }
        if(!parse_arm_config(j,&config)) { send_error("policy_rejected"); return; }
        bool has_mainnet=agent_session_has_mainnet(&config);
        strcpy(chains,"Chains ");
        bool first_c=true;
        const struct { unsigned bit; const char *name; } clist[] = {
            {AGENT_CHAIN_BASE,"BASE SEP"},{AGENT_CHAIN_ETH,"ETH SEP"},
            {AGENT_CHAIN_BASE_MAINNET,"BASE MAINNET"},{AGENT_CHAIN_ARBITRUM,"ARB MAINNET"},
            {AGENT_CHAIN_BSC,"BSC MAINNET"},{AGENT_CHAIN_POLYGON,"POL MAINNET"}
        };
        for(size_t ci=0;ci<sizeof(clist)/sizeof(clist[0]);ci++) {
            if(config.chains&clist[ci].bit) {
                if(!first_c) strncat(chains,"+",sizeof(chains)-strlen(chains)-1);
                strncat(chains,clist[ci].name,sizeof(chains)-strlen(chains)-1);
                first_c=false;
            }
        }
        strcpy(opsline,"Ops ");
        if(config.ops&AGENT_OP_AAVE_APPROVE) strcat(opsline,"approve ");
        if(config.ops&AGENT_OP_AAVE_SUPPLY) strcat(opsline,"supply ");
        if(config.ops&AGENT_OP_AAVE_WITHDRAW) strcat(opsline,"withdraw ");
        if(config.ops&AGENT_OP_AAVE_REPAY) strcat(opsline,"repay ");
        if(config.ops&AGENT_OP_UNI_SWAP) strcat(opsline,"swap ");
        if(config.ops&AGENT_OP_UNI_MINT) strcat(opsline,"mint ");
        if(config.ops&AGENT_OP_UNI_INCREASE) strcat(opsline,"inc ");
        if(config.ops&AGENT_OP_UNI_DECREASE) strcat(opsline,"dec ");
        if(config.ops&AGENT_OP_UNI_COLLECT) strcat(opsline,"col ");
        if(config.ops&AGENT_OP_WETH_WRAP) strcat(opsline,"wrap ");
        if(config.ops&AGENT_OP_WETH_UNWRAP) strcat(opsline,"unwrap ");
        if(config.ops&AGENT_OP_UNI_APPROVE) strcat(opsline,"uniappr ");
        snprintf(limits,sizeof(limits),"%lu h, %lu signatures",
            (unsigned long)((config.duration_s+3599)/3600), (unsigned long)config.max_sigs);
        format_units(usdc_op,sizeof(usdc_op),config.usdc_op,6,"USDC per op");
        format_units(usdc_total,sizeof(usdc_total),config.usdc_total,6,"USDC total");
        format_units(weth_op,sizeof(weth_op),config.weth_op,18,"WETH per op");
        format_units(weth_total,sizeof(weth_total),config.weth_total,18,"WETH total");
        format_units(gas,sizeof(gas),config.gas_wei,18,has_mainnet?"native gas":"ETH gas");
        if(has_mainnet) {
            lines[nlines++]="!MAINNET REAL FUNDS!";
            lines[nlines++]="WARNING: REAL MONEY";
        }
        lines[nlines++]=chains;
        lines[nlines++]=opsline;
        lines[nlines++]=limits;
        lines[nlines++]=usdc_op;
        lines[nlines++]=usdc_total;
        lines[nlines++]=weth_op;
        lines[nlines++]=weth_total;
        lines[nlines++]=gas;
        lines[nlines++]="Borrow+send manual";
        if(config.chains&(AGENT_CHAIN_BASE|AGENT_CHAIN_BASE_MAINNET|AGENT_CHAIN_ARBITRUM)) lines[nlines++]="L1 data fees extra";
        if(agent_session_high_limits(&config)) lines[nlines++]="HIGH LIMITS";
        if(!ui_confirm(has_mainnet?"ARM MAINNET":"ARM AUTONOMY",lines,nlines,120000000)) { send_error("approval_rejected"); return; }
        int64_t now=esp_timer_get_time();
        if(!still_authorized(false)) return;
        if(!agent_session_arm_config(now,&config)) { send_error("policy_rejected"); return; }
        unlock_until=now+IDLE_US;
        serial_secure_reply((const uint8_t*)"{\"ok\":true}",11); return;
    }
    if(!strcmp(op,"set_time")) {
        uint64_t sec=0; char s[32];
        if(!read_u64(j,"epoch_seconds",&sec,true)||sec<1700000000||sec>4102444800ULL) { send_error("invalid_time"); return; }
        snprintf(s,sizeof(s),"%" PRIu64,sec);
        const char *lines[]={"Set clock epoch",s,"Verify against local time"};
        if(!ui_confirm("SET CLOCK",lines,3,60000000)) { send_error("approval_rejected"); return; }
        record_approval(true);
        clock_anchor_sec=sec; clock_anchor_us=esp_timer_get_time();
        serial_secure_reply((const uint8_t*)"{\"ok\":true}",11); return;
    }
    if(!strcmp(op,"personal_sign")) { handle_personal_sign(j); return; }
    if(!strcmp(op,"sign_typed_data")) { send_error("typed_data_requires_full_review"); return; }
    transact(j);
}
typedef union { max_align_t alignment; size_t size; } alloc_head_t;
static void *json_alloc(size_t n) {
    if(n>SIZE_MAX-sizeof(alloc_head_t)) return NULL;
    alloc_head_t *p=malloc(sizeof(*p)+n); if(!p) return NULL;
    p->size=n; return p+1;
}
static void json_free(void *v) {
    if(!v) return;
    alloc_head_t *p=(alloc_head_t*)v-1;
    size_t n=p->size; secure_wipe(p,sizeof(*p)+n); free(p);
}
void app_main(void) {
#ifdef PIXRO_SECURE_BUILD
    // Never open NVS or start serial services on a partially protected unit.
    if (!pixro_security_ready()) {
        for (;;) vTaskDelay(pdMS_TO_TICKS(1000));
    }
#endif
    /* Radio stays off. Enable the ESP32 SAR entropy source for esp_random. */
    bootloader_random_enable();
    if(nvs_flash_init()!=ESP_OK || !ui_init() || !serial_secure_init()) {
        lock_all(); for(;;) vTaskDelay(pdMS_TO_TICKS(1000));
    }
    cJSON_Hooks hooks={.malloc_fn=json_alloc,.free_fn=json_free}; cJSON_InitHooks(&hooks);
    home();
    for(;;) {
        if(ui_menu_requested()) local_action();
        if(unlock_until && !session_open(esp_timer_get_time())) { lock_all(); home(); }
        size_t n=serial_secure_poll((uint8_t*)request_buf,SERIAL_PLAIN_MAX);
        if(n) {
            request_buf[n]=0;
            if(memchr(request_buf,0,n) || strstr(request_buf,"\\u0000")) send_error("invalid_request");
            else {
                cJSON *j=cJSON_ParseWithOpts(request_buf,NULL,1);
                if(cJSON_IsObject(j)) handle_request(j); else send_error("invalid_request");
                cJSON_Delete(j);
                home();
            }
            secure_wipe(request_buf,sizeof(request_buf)); secure_wipe(response_buf,sizeof(response_buf));
        }
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}
