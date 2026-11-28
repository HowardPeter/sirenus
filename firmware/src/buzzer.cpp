// Buzzer driver (buzzer build). Compiled only when BEACON_BUZZER is set (2.1, 4.1).
// Spec: .kiro/specs/beacon-rgb-buzzer/design.md, "Buzzer driver".
//
// Passive active-low off (2.7, 2.8): verified in the pinned core (espressif32 8.0.0,
// Arduino core 3.3.12, cores/esp32/esp32-hal-ledc.c): ledcWriteChannel() turns any duty
// >= (2^res - 1) into 2^res, which the LEDC hardware holds as constant full on. So
// active-low off is max duty and no detach or re-attach is needed.
// Own pin and LEDC channel; no dependency on the light driver.
#ifdef BEACON_BUZZER

#include "buzzer.h"

#include <Arduino.h>

#include "hardware.h"

namespace buzzer {
namespace {

constexpr uint8_t kPwmBits = 8;
constexpr uint32_t kMaxDuty = (1u << kPwmBits) - 1;
constexpr uint32_t kHalfDuty = 1u << (kPwmBits - 1);

uint32_t passiveDuty(bool on) {
  const uint32_t duty = on ? kHalfDuty : 0;  // 50 % tone, or constant low
  return hw::kBuzzerActiveLow ? (kMaxDuty - duty) : duty;
}

}  // namespace

void set(bool on) {
  if (hw::kBuzzerPassive) {
    ledcWriteChannel(hw::kBuzzerChannel, passiveDuty(on));
  } else {
    digitalWrite(hw::kBuzzerPin, (on != hw::kBuzzerActiveLow) ? HIGH : LOW);
  }
}

void start() {
  if (hw::kBuzzerPassive) {
    if (!ledcAttachChannel(hw::kBuzzerPin, hw::kBuzzerToneHz, kPwmBits, hw::kBuzzerChannel)) {
      Serial.printf("buzzer: attach_failed pin=%u\n", static_cast<unsigned>(hw::kBuzzerPin));
    }
  } else {
    // Write the off level before the pin becomes an output, so it never glitches.
    digitalWrite(hw::kBuzzerPin, hw::kBuzzerActiveLow ? HIGH : LOW);
    pinMode(hw::kBuzzerPin, OUTPUT);
  }
  set(false);
}

}  // namespace buzzer

#endif  // BEACON_BUZZER
