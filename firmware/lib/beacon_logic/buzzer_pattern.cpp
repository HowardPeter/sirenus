#include "buzzer_pattern.h"

#include "hardware.h"

namespace beacon {
namespace {

// One rule for levels 2 and 3 (2.3, 2.4, 2.5, 2.9).
bool beep(uint32_t age, uint32_t onMs, uint32_t periodMs, uint32_t limitMs) {
  return age < limitMs && (age % periodMs) < onMs;
}

}  // namespace

bool buzzerOn(DisplayState state, uint32_t elapsedMs) {
  switch (state) {
    case DisplayState::Level2:
      return beep(elapsedMs, hw::kBuzzerLevel2OnMs, hw::kBuzzerLevel2PeriodMs,
                  hw::kBuzzerLevel2LimitMs);
    case DisplayState::Level3:
      return beep(elapsedMs, hw::kBuzzerLevel3OnMs, hw::kBuzzerLevel3PeriodMs,
                  hw::kBuzzerLevel3LimitMs);
    case DisplayState::Level0:
    case DisplayState::Level1:
    case DisplayState::Offline:
    case DisplayState::NoSignal:
      return false;
  }
  return false;
}

}  // namespace beacon
