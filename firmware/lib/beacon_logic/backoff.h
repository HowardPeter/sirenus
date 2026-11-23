// Reconnect backoff schedule. Pure C++, no Arduino includes.
// Delays come from hw::kReconnectDelaysMs (include/hardware.h). Spec: .kiro/specs/beacon-firmware/ (5.9).
#pragma once

#include <cstddef>
#include <cstdint>

namespace beacon {

// Fixed schedule, no jitter. Wi-Fi and MQTT attempts share one instance.
class Backoff {
 public:
  // Delay in ms to wait after the next failed attempt. Advances the schedule;
  // after the last entry the last delay repeats.
  uint32_t nextDelayMs();

  // Call after a successful connect: the next failure starts at the first delay.
  void reset();

 private:
  size_t index_ = 0;
};

}  // namespace beacon
