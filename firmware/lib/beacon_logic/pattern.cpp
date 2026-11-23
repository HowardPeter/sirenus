#include "pattern.h"

#include "hardware.h"

namespace beacon {
namespace {

constexpr uint32_t kFull = 255;
// No_Signal blip level: a quarter of full scale, so dim before the cap.
constexpr uint32_t kNoSignalLevel = 64;

// Applies the brightness cap: 0..255 in, 0..kBrightnessCap out.
uint8_t capped(uint32_t level) {
  return static_cast<uint8_t>((level * hw::kBrightnessCap) / kFull);
}

// Integer triangle wave: 0 at phase 0, 255 at half period, back to 0.
uint32_t triangle(uint32_t elapsedMs, uint32_t periodMs) {
  const uint32_t phase = elapsedMs % periodMs;
  const uint32_t half = periodMs / 2;
  const uint32_t rise = phase < half ? phase : periodMs - phase;
  return (rise * kFull) / half;
}

Frame frame(Rgb colour, uint32_t level) {
  Frame f;
  f.colour = colour;
  f.intensity = capped(level);
  return f;
}

constexpr Rgb kGreen{0, 255, 0};
constexpr Rgb kYellow{255, 180, 0};
constexpr Rgb kRed{255, 0, 0};
constexpr Rgb kBlue{0, 0, 255};
constexpr Rgb kWhite{255, 255, 255};

}  // namespace

Frame patternFor(DisplayState state, uint32_t elapsedMs) {
  switch (state) {
    case DisplayState::Level0:
      return frame(kGreen, kFull);
    case DisplayState::Level1:
      return frame(kYellow, triangle(elapsedMs, hw::kLevel1BreathePeriodMs));
    case DisplayState::Level2: {
      const uint32_t phase = elapsedMs % (hw::kLevel2OnMs + hw::kLevel2OffMs);
      return frame(kRed, phase < hw::kLevel2OnMs ? kFull : 0);
    }
    case DisplayState::Level3: {
      const uint32_t phase = elapsedMs % hw::kLevel3PeriodMs;
      return frame(kRed, phase < hw::kLevel3OnMs ? kFull : 0);
    }
    case DisplayState::Offline: {
      const uint32_t phase = elapsedMs % (hw::kOfflineOnMs + hw::kOfflineOffMs);
      return frame(kBlue, phase < hw::kOfflineOnMs ? kFull : 0);
    }
    case DisplayState::NoSignal: {
      const uint32_t phase = elapsedMs % hw::kNoSignalPeriodMs;
      return frame(kWhite, phase < hw::kNoSignalBlinkMs ? kNoSignalLevel : 0);
    }
  }
  return Frame{};
}

}  // namespace beacon
