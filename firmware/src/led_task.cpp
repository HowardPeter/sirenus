// LED task. Spec: .kiro/specs/beacon-firmware/design.md, "Non-blocking animation".
// Runs in its own FreeRTOS task so a blocking TLS handshake or MQTT connect in
// the loop task cannot freeze the animation (3.6). It makes no network calls.
#include "led_task.h"

#include <Arduino.h>

#include <atomic>

#include "hardware.h"
#include "light_driver.h"
#include "pattern.h"

#ifdef BEACON_BUZZER
#include "buzzer.h"
#include "buzzer_pattern.h"
#endif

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

void ledTask(void*) {
  uint8_t current = g_state.load();
  uint32_t stateStartMs = millis();  // restarted on every state change (3.7)
  TickType_t lastWake = xTaskGetTickCount();
#ifdef BEACON_BUZZER
  bool buzzerState = false;  // buzzer::start() left the pin at the off level
#endif

  for (;;) {
    const uint8_t latest = g_state.load();
    const uint32_t now = millis();
    if (latest != current) {
      current = latest;
      stateStartMs = now;
    }
    light::show(beacon::patternFor(static_cast<beacon::DisplayState>(current),
                                   now - stateStartMs));
#ifdef BEACON_BUZZER
    const bool wantBuzzer =
        beacon::buzzerOn(static_cast<beacon::DisplayState>(current), now - stateStartMs);
    if (wantBuzzer != buzzerState) {
      buzzerState = wantBuzzer;
      buzzer::set(wantBuzzer);
    }
#endif
    vTaskDelayUntil(&lastWake, pdMS_TO_TICKS(hw::kFrameIntervalMs));
  }
}

}  // namespace

void start() {
#ifdef BEACON_BUZZER
  buzzer::start();  // first: silent before the light attaches its pins (3.4)
#endif
  light::start();
  xTaskCreatePinnedToCore(ledTask, "led", kTaskStackBytes, nullptr, kTaskPriority, nullptr,
                          ARDUINO_RUNNING_CORE);
}

void setState(beacon::DisplayState state) {
  g_state.store(static_cast<uint8_t>(state));
}

}  // namespace led
