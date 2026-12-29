// Shared input flow. The display and event functions are supplied by
// local_ui.c on the board and by a scripted fixture in host tests.
bool ui_pin(const char *title,uint8_t *pin) {
    unsigned i=0, digit=esp_random()%10;
    while(i<WALLET_PIN_SIZE) {
        char mask[WALLET_PIN_SIZE+1];
        memset(mask,'-',WALLET_PIN_SIZE);
        memset(mask,'*',i);
        mask[i]='0'+digit;
        mask[WALLET_PIN_SIZE]=0;
        row(0,title); row(3,mask); row(6,"Hold Top: Back"); row(7,"Top: Next  Bottom OK");
        secure_wipe(mask,sizeof(mask));
        if(!flush()) return false;
        switch(input()) {
        case ADVANCE: digit=(digit+1)%10; break;
        case SELECT: pin[i++]='0'+digit; digit=esp_random()%10; break;
        case BACK: if(!i) return false; pin[--i]=0; break;
        default: return false;
        }
    }
    ui_status("PIN ENTERED","PLEASE WAIT");
    return true;
}


// Printable ASCII is already NFKD. Name punctuation explicitly because
// the compact display font cannot distinguish all printable characters.
static bool passphrase(char out[129]) {
    static const char *groups[]={"DONE","LOWERCASE","UPPERCASE","DIGITS","SYMBOLS","SPACE"};
    static const char *symbols[]={
        "EXCLAMATION","DOUBLE QUOTE","HASH","DOLLAR","PERCENT","AMPERSAND","SINGLE QUOTE",
        "LEFT PAREN","RIGHT PAREN","ASTERISK","PLUS","COMMA","MINUS","DOT","SLASH",
        "COLON","SEMICOLON","LESS THAN","EQUALS","GREATER THAN","QUESTION","AT",
        "LEFT BRACKET","BACKSLASH","RIGHT BRACKET","CARET","UNDERSCORE","BACKTICK",
        "LEFT BRACE","PIPE","RIGHT BRACE","TILDE"
    };
    static const char punctuation[]="!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
    _Static_assert(sizeof(punctuation)-1==sizeof(symbols)/sizeof(*symbols),"symbol table");
    unsigned n=0, group=0, index=0;
    bool editing=false;
    for(;;) {
        char label[24], item[2]={0};
        snprintf(label,sizeof(label),"PASSPHRASE %u",n);
        row(0,label);
        row(2,group==0 && !n?"NONE":groups[group]);
        if(editing) {
            item[0]=group==4?punctuation[index]:(group==1?'a':group==2?'A':'0')+index;
            row(4,group==4?symbols[index]:item);
        }
        row(6,"Hold Top: Back"); row(7,"Top: Next  Bottom OK");
        if(!flush()) return false;
        event_t e=input();
        if(e==BACK) {
            if(editing) editing=false;
            else if(n) out[--n]=0;
            else return false;
        } else if(e==ADVANCE) {
            if(editing) index=(index+1)%(group==4?32:group==3?10:26);
            else if(n<128) group=(group+1)%6;
        } else if(e==SELECT) {
            if(!group) return true;
            if(editing || group==5) {
                out[n++]=group==5?' ':item[0];
                editing=false;
                if(n==128) group=0;
            } else { editing=true; index=0; }
        } else return false;
    }
}

bool ui_import(uint8_t seed[64]) {
    char extra[129]={0}, phrase[216]={0}, prefix[9]={0}, label[24]={0}, choice[24]={0};
    size_t offsets[25]={0};
    unsigned count=12, index=0, cursor=0;
    bool ok=false;
    for(;;) {
        row(0,"IMPORT BIP39"); row(2,count==12?"12 ENGLISH WORDS":"24 ENGLISH WORDS");
        row(4,"SHIELD DISPLAY"); row(7,"Top: Next  Bottom OK");
        if(!flush()) goto done;
        event_t e=input();
        if(e==SELECT) break;
        if(e!=ADVANCE) goto done;
        count=36-count;
    }
    while(index<count) {
        word_options_t options=word_options(prefix);
        if(!options.count) goto done;
        snprintf(label,sizeof(label),"WORD %u/%u",index+1,count);
        const char *word=options.words[cursor];
        if(word) snprintf(choice,sizeof(choice),"USE %s",word);
        else snprintf(choice,sizeof(choice),"%s%c",prefix,options.letters[cursor]);
        row(0,label); row(3,choice); row(6,"Hold Top: Back"); row(7,"Top: Next  Bottom OK");
        if(!flush()) goto done;
        event_t e=input();
        if(e==ADVANCE) { cursor=(cursor+1)%options.count; continue; }
        size_t len=strlen(prefix);
        if(e==BACK) {
            if(len) prefix[len-1]=0;
            else if(index) {
                --index;
                secure_wipe(phrase+offsets[index],sizeof(phrase)-offsets[index]);
            } else goto done;
        } else if(e==SELECT && word) {
            size_t off=offsets[index];
            int n=snprintf(phrase+off,sizeof(phrase)-off,"%s%s",index?" ":"",word);
            if(n<0 || (size_t)n>=sizeof(phrase)-off) goto done;
            offsets[++index]=off+n;
            secure_wipe(prefix,sizeof(prefix));
        } else if(e==SELECT && len<8) prefix[len]=options.letters[cursor];
        else goto done;
        cursor=0;
        if(index==count && bip39_mnemonic_validate(NULL,phrase)!=WALLY_OK) {
            ui_status("BAD CHECKSUM","Bottom: Retry");
            if(input()!=SELECT) goto done;
            --index;
            secure_wipe(phrase+offsets[index],sizeof(phrase)-offsets[index]);
        }
    }
    if(!passphrase(extra)) goto done;
    ui_status("DERIVING ADDRESS","PLEASE WAIT");
    ok=bip39_mnemonic_to_seed512(phrase,extra,seed,64)==WALLY_OK;
done:
    secure_wipe(extra,sizeof(extra));
    secure_wipe(phrase,sizeof(phrase));
    secure_wipe(prefix,sizeof(prefix));
    secure_wipe(choice,sizeof(choice));
    secure_wipe(offsets,sizeof(offsets));
    if(!ok) ui_status("IMPORT CANCELLED","NOT SAVED");
    return ok;
}
