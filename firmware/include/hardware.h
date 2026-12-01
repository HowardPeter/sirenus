// Beacon hardware settings (M6). Compile-time constants, committed.
// Spec: .kiro/specs/beacon-firmware/design.md, "Hardware constants".
// Plain C++ with no Arduino includes, so lib/beacon_logic and the host tests can use it.
#pragma once

#include <cstddef>
#include <cstdint>

namespace hw {

// ---- Strip (6.3) ----------------------------------------------------------
// ESP32 DevKit V1, WS2812B ring.
constexpr uint8_t kLedDataPin = 5;   // GPIO 5
constexpr uint16_t kLedCount = 16;

// Brightness cap, 64 of 255. Applied inside the pattern function (3.5).
constexpr uint8_t kBrightnessCap = 64;

// FastLED power limit, a runtime guard on the strip's total draw.
constexpr uint8_t kPowerLimitVolts = 5;
constexpr uint16_t kPowerLimitMilliamps = 300;

// ---- RGB LED (beacon-rgb-buzzer 4.4, 1.5) ---------------------------------
// Used by the RGB build only; valid and unused in other builds.
// Every LEDC pin is attached with an explicit channel (Arduino core 3.x).
constexpr uint8_t kRgbPinRed = 25;
constexpr uint8_t kRgbPinGreen = 26;
constexpr uint8_t kRgbPinBlue = 27;
constexpr uint8_t kRgbChannelRed = 0;
constexpr uint8_t kRgbChannelGreen = 1;
constexpr uint8_t kRgbChannelBlue = 2;

// true = common anode (duty inverted). Default is common cathode.
constexpr bool kRgbCommonAnode = false;

// Per-colour trim, applied after the brightness cap. 255 = no change.
constexpr uint8_t kRgbTrimRed = 255;
constexpr uint8_t kRgbTrimGreen = 255;
constexpr uint8_t kRgbTrimBlue = 255;

// ---- Buzzer (beacon-rgb-buzzer 4.4, 2.3, 2.4, 2.7, 2.8, 2.9) -------------
// Used by buzzer builds only; valid and unused in other builds.
constexpr uint8_t kBuzzerPin = 33;  // GPIO 33

// false = active module (GPIO level), true = passive module (LEDC tone).
constexpr bool kBuzzerPassive = false;

// true = module sounds when the pin is low.
constexpr bool kBuzzerActiveLow = false;

// Passive tone and its LEDC channel (explicit, timer 2 on the original ESP32).
constexpr uint32_t kBuzzerToneHz = 2700;
constexpr uint8_t kBuzzerChannel = 4;

// Beep timings. A beep starts at the start of each period and lasts "on" ms;
// beeps stop once State_Age reaches the limit. Level 3 beeps faster than level 2.
// Keep the periods equal to the light's periods so each beep starts with a flash.
constexpr uint32_t kBuzzerLevel2OnMs = 100;
constexpr uint32_t kBuzzerLevel2PeriodMs = 1000;
constexpr uint32_t kBuzzerLevel2LimitMs = 30000;
constexpr uint32_t kBuzzerLevel3OnMs = 100;
constexpr uint32_t kBuzzerLevel3PeriodMs = 334;
constexpr uint32_t kBuzzerLevel3LimitMs = 60000;

// ---- Animation ------------------------------------------------------------
constexpr uint32_t kFrameIntervalMs = 20;

// ---- MQTT -----------------------------------------------------------------
constexpr size_t kMqttBufferBytes = 512;
constexpr uint16_t kMqttKeepAliveSeconds = 30;

// ---- Reconnect schedule (5.9) ---------------------------------------------
// Fixed delays in ms, no jitter. After the last entry, its value repeats.
constexpr uint32_t kReconnectDelaysMs[] = {1000, 2000, 5000, 10000};
constexpr size_t kReconnectDelayCount =
    sizeof(kReconnectDelaysMs) / sizeof(kReconnectDelaysMs[0]);

// ---- Pattern timings (3.1 to 3.4, 5.10) -----------------------------------
// Level 1: yellow breathe, one full cycle.
constexpr uint32_t kLevel1BreathePeriodMs = 4000;

// Level 2: red, 500 ms on and 500 ms off, 1 flash per second.
constexpr uint32_t kLevel2OnMs = 500;
constexpr uint32_t kLevel2OffMs = 500;

// Level 3: red, 334 ms period, about 2.99 flashes per second (never above 3).
constexpr uint32_t kLevel3PeriodMs = 334;
constexpr uint32_t kLevel3OnMs = 167;

// Offline: blue, 2 s on and 2 s off.
constexpr uint32_t kOfflineOnMs = 2000;
constexpr uint32_t kOfflineOffMs = 2000;

// No_Signal: dim white, a 100 ms blink every 3 s.
constexpr uint32_t kNoSignalPeriodMs = 3000;
constexpr uint32_t kNoSignalBlinkMs = 100;

}  // namespace hw
