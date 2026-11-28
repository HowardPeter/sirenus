// WS2812 strip driver (default build). Compiled unless BEACON_LED_RGB is set (1.8, 4.2).
// The strip lines moved here unchanged from led_task.cpp.
#ifndef BEACON_LED_RGB

#include "light_driver.h"

#include <Arduino.h>
#include <FastLED.h>

#include "hardware.h"

namespace light {
namespace {

CRGB g_leds[hw::kLedCount];

}  // namespace

void show(const beacon::Frame& frame) {
  // Colour is full scale; intensity already carries the brightness cap (3.5).
  const CRGB pixel(scale8(frame.colour.r, frame.intensity),
                   scale8(frame.colour.g, frame.intensity),
                   scale8(frame.colour.b, frame.intensity));
  fill_solid(g_leds, hw::kLedCount, pixel);
  FastLED.show();
}

void start() {
  FastLED.addLeds<WS2812B, hw::kLedDataPin, GRB>(g_leds, hw::kLedCount);
  // Runtime guard on the strip's total draw (6.3).
  FastLED.setMaxPowerInVoltsAndMilliamps(hw::kPowerLimitVolts, hw::kPowerLimitMilliamps);
  FastLED.setBrightness(255);  // the cap is applied inside patternFor
  show(beacon::patternFor(beacon::DisplayState::Offline, 0));
}

}  // namespace light

#endif  // BEACON_LED_RGB
