#pragma once
#include "agent_policy.h"
#include "evm1559.h"

bool review_transaction(const ap_request_t *request, const ap_tx_t *transaction,
                        const uint8_t owner[20]);
bool review_personal_message(const uint8_t *message, size_t message_len,
                             const uint8_t digest[32]);
