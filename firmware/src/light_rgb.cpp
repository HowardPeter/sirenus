// RGB LED driver (RGB build). Compiled only when BEACON_LED_RGB is set (4.1, 4.3).
// Spec: .kiro/specs/beacon-rgb-buzzer/design.md, "RGB driver" and "Error Handling".
//
// Off is a constant pin level (1.4). Verified in the pinned core (espressif32 8.0.0,
// Arduino core 3.3.12, cores/esp32/esp32-hal-ledc.c): ledcWriteChannel() turns any duty
// >= (2^res - 1) into 2^res, which the LEDC hardware holds as constant full on. So plain
// duty is used for both polarities: common cathode off is duty 0, common anode off is
// inverted duty 255. No detach or re-attach is needed.
#ifdef BEACON_LED_RGB

#include "light_driver.h"

#include <Arduino.h>

#include "hardware.h"
#include "rgb_output.h"

namespace light {
namespace {

constexpr uint32_t kPwmFreqHz = 5000;  // above visible flicker at the 20 ms frame step
constexpr uint8_t kPwmBits = 8;

void attach(uint8_t pin, uint8_t channel) {
  if (!ledcAttachChannel(pin, kPwmFreqHz, kPwmBits, channel)) {
    // One line with the pin number only; the driver carries on (Error Handling).
    Serial.printf("light: attach_failed pin=%u\n", static_cast<unsigned>(pin));
  }
}

void write(uint8_t channel, uint8_t colour, uint8_t intensity, uint8_t trim) {
  const uint8_t duty = beacon::rgbDuty(colour, intensity, trim);
  ledcWriteChannel(channel, beacon::polarityDuty(duty, hw::kRgbCommonAnode));
}

}  // namespace

void show(const beacon::Frame& frame) {
  write(hw::kRgbChannelRed, frame.colour.r, frame.intensity, hw::kRgbTrimRed);
  write(hw::kRgbChannelGreen, frame.colour.g, frame.intensity, hw::kRgbTrimGreen);
  write(hw::kRgbChannelBlue, frame.colour.b, frame.intensity, hw::kRgbTrimBlue);
}

void start() {
  attach(hw::kRgbPinRed, hw::kRgbChannelRed);
  attach(hw::kRgbPinGreen, hw::kRgbChannelGreen);
  attach(hw::kRgbPinBlue, hw::kRgbChannelBlue);
  show(beacon::patternFor(beacon::DisplayState::Offline, 0));  // 1.6
}

}  // namespace light

#endif  // BEACON_LED_RGB
