#include "idle.h"
#include <assert.h>
int main(void) {
    int64_t start=INT64_C(8000000000), end=start+IDLE_US;
    assert(end-start==INT64_C(3600000000));
    assert(renew_idle(end,end-1,false)==end);
    assert(renew_idle(end,end-1,true)==end-1+IDLE_US);
    assert(renew_idle(end,end,true)==end);
    assert(renew_idle(0,start,true)==0);
}
