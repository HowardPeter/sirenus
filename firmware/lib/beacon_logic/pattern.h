// Pattern function. Pure C++, no Arduino includes.
// Maps (display state, ms since that state began) to a colour and an intensity.
// Spec: .kiro/specs/beacon-firmware/design.md, "Patterns" (3.1 to 3.5, 3.7, 5.10).
#pragma once

#include <cstdint>

#include "display_state.h"

namespace beacon {

struct Rgb {
  uint8_t r = 0;
  uint8_t g = 0;
  uint8_t b = 0;
};

struct Frame {
  Rgb colour;             // full-scale hue, not dimmed
  uint8_t intensity = 0;  // 0..hw::kBrightnessCap, cap already applied (3.5)
};

// `elapsedMs` is the time since `state` began. The caller restarts it to 0 on
// every state change, which drops the previous pattern (3.7).
Frame patternFor(DisplayState state, uint32_t elapsedMs);

}  // namespace beacon
