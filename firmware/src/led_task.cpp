// LED task. Spec: .kiro/specs/beacon-firmware/design.md, "Non-blocking animation".
// Runs in its own FreeRTOS task so a blocking TLS handshake or MQTT connect in
// the loop task cannot freeze the animation (3.6). It makes no network calls.
#include "led_task.h"

#include <Arduino.h>
#include <FastLED.h>

#include <atomic>

#include "hardware.h"
#include "pattern.h"

#ifndef ARDUINO_RUNNING_CORE
#ifdef CONFIG_ARDUINO_RUNNING_CORE
#define ARDUINO_RUNNING_CORE CONFIG_ARDUINO_RUNNING_CORE
#else
#define ARDUINO_RUNNING_CORE 1
#endif
#endif

namespace led {
namespace {

constexpr UBaseType_t kTaskPriority = 2;  // the Arduino loop task is 1
constexpr uint32_t kTaskStackBytes = 4096;

// The only state shared with the network code: one writer, one reader.
std::atomic<uint8_t> g_state{static_cast<uint8_t>(beacon::DisplayState::Offline)};

CRGB g_leds[hw::kLedCount];

void render(const beacon::Frame& frame) {
  // Colour is full scale; intensity already carries the brightness cap (3.5).
  const CRGB pixel(scale8(frame.colour.r, frame.intensity),
                   scale8(frame.colour.g, frame.intensity),
                   scale8(frame.colour.b, frame.intensity));
  fill_solid(g_leds, hw::kLedCount, pixel);
  FastLED.show();
}

void ledTask(void*) {
  uint8_t current = g_state.load();
  uint32_t stateStartMs = millis();  // restarted on every state change (3.7)
  TickType_t lastWake = xTaskGetTickCount();

  for (;;) {
    const uint8_t latest = g_state.load();
    const uint32_t now = millis();
    if (latest != current) {
      current = latest;
      stateStartMs = now;
    }
    render(beacon::patternFor(static_cast<beacon::DisplayState>(current),
                              now - stateStartMs));
    vTaskDelayUntil(&lastWake, pdMS_TO_TICKS(hw::kFrameIntervalMs));
  }
}

}  // namespace

void start() {
  FastLED.addLeds<WS2812B, hw::kLedDataPin, GRB>(g_leds, hw::kLedCount);
  // Runtime guard on the strip's total draw (6.3).
  FastLED.setMaxPowerInVoltsAndMilliamps(hw::kPowerLimitVolts, hw::kPowerLimitMilliamps);
  FastLED.setBrightness(255);  // the cap is applied inside patternFor
  render(beacon::patternFor(beacon::DisplayState::Offline, 0));
  xTaskCreatePinnedToCore(ledTask, "led", kTaskStackBytes, nullptr, kTaskPriority, nullptr,
                          ARDUINO_RUNNING_CORE);
}

void setState(beacon::DisplayState state) {
  g_state.store(static_cast<uint8_t>(state));
}

}  // namespace led
