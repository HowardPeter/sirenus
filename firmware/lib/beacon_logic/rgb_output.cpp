#include "rgb_output.h"

namespace beacon {
namespace {

// Same formula as FastLED scale8: (value * (1 + scale)) >> 8.
uint8_t scale(uint8_t value, uint8_t by) {
  return static_cast<uint8_t>((static_cast<uint16_t>(value) * (1u + by)) >> 8);
}

}  // namespace

uint8_t rgbDuty(uint8_t colour, uint8_t intensity, uint8_t trim) {
  return scale(scale(colour, intensity), trim);
}

uint8_t polarityDuty(uint8_t duty, bool commonAnode) {
  return commonAnode ? static_cast<uint8_t>(255u - duty) : duty;
}

}  // namespace beacon
