// RGB LED output helpers. Pure C++, no Arduino includes.
// Spec: .kiro/specs/beacon-rgb-buzzer/design.md, "RGB driver" (1.2, 1.4, 1.5).
#pragma once

#include <cstdint>

namespace beacon {

// Duty for one colour channel: colour scaled by the (already capped) intensity,
// then by the per-colour trim. Same product as FastLED scale8 on the strip, so
// trim 255 gives the strip's value unchanged and trim 0 gives 0 (1.2, 1.5).
uint8_t rgbDuty(uint8_t colour, uint8_t intensity, uint8_t trim);

// Pin duty for the LED polarity. Common cathode: duty as is. Common anode:
// 255 minus duty, so the same colour shows (1.4).
uint8_t polarityDuty(uint8_t duty, bool commonAnode);

}  // namespace beacon
