#pragma once
#include <stdint.h>
#include <stdbool.h>

#define IDLE_US INT64_C(3600000000)
static inline int64_t renew_idle(int64_t deadline, int64_t now, bool approved) {
    return approved && now < deadline ? now + IDLE_US : deadline;
}
