#include "backoff.h"

#include "hardware.h"

namespace beacon {

uint32_t Backoff::nextDelayMs() {
  const uint32_t delay = hw::kReconnectDelaysMs[index_];
  if (index_ + 1 < hw::kReconnectDelayCount) {
    ++index_;
  }
  return delay;
}

void Backoff::reset() { index_ = 0; }

}  // namespace beacon
