// Property 8: pattern unchanged. Host test, no Arduino.
// Pins patternFor output to fixed values (cap 64/255) so the RGB build, which
// reuses it as is, cannot drift from the strip build.
// Spec: .kiro/specs/beacon-rgb-buzzer/ (1.1, 1.7).
#include <unity.h>

#include <cstdint>

#include "pattern.h"

using beacon::DisplayState;
using beacon::Frame;
using beacon::Rgb;

namespace {

constexpr Rgb kGreen{0, 255, 0};
constexpr Rgb kYellow{255, 180, 0};
constexpr Rgb kRed{255, 0, 0};
constexpr Rgb kBlue{0, 0, 255};
constexpr Rgb kWhite{255, 255, 255};

struct Sample {
  DisplayState state;
  uint32_t ageMs;
  Rgb colour;
  uint8_t intensity;
};

// Values were computed by hand from the pattern rules and the cap of 64.
constexpr Sample kSamples[] = {
    // Level 0: steady green.
    {DisplayState::Level0, 0, kGreen, 64},
    {DisplayState::Level0, 12345, kGreen, 64},
    // Level 1: 4000 ms triangle breathe.
    {DisplayState::Level1, 0, kYellow, 0},
    {DisplayState::Level1, 500, kYellow, 15},
    {DisplayState::Level1, 1000, kYellow, 31},
    {DisplayState::Level1, 2000, kYellow, 64},
    {DisplayState::Level1, 3000, kYellow, 31},
    {DisplayState::Level1, 3999, kYellow, 0},
    {DisplayState::Level1, 4000, kYellow, 0},
    // Level 2: 500 ms on, 500 ms off.
    {DisplayState::Level2, 0, kRed, 64},
    {DisplayState::Level2, 499, kRed, 64},
    {DisplayState::Level2, 500, kRed, 0},
    {DisplayState::Level2, 999, kRed, 0},
    {DisplayState::Level2, 1000, kRed, 64},
    // Level 3: 167 ms on in a 334 ms period.
    {DisplayState::Level3, 0, kRed, 64},
    {DisplayState::Level3, 166, kRed, 64},
    {DisplayState::Level3, 167, kRed, 0},
    {DisplayState::Level3, 333, kRed, 0},
    {DisplayState::Level3, 334, kRed, 64},
    // Offline: 2000 ms on, 2000 ms off.
    {DisplayState::Offline, 0, kBlue, 64},
    {DisplayState::Offline, 1999, kBlue, 64},
    {DisplayState::Offline, 2000, kBlue, 0},
    {DisplayState::Offline, 3999, kBlue, 0},
    {DisplayState::Offline, 4000, kBlue, 64},
    // No_Signal: 100 ms dim white blip every 3000 ms.
    {DisplayState::NoSignal, 0, kWhite, 16},
    {DisplayState::NoSignal, 99, kWhite, 16},
    {DisplayState::NoSignal, 100, kWhite, 0},
    {DisplayState::NoSignal, 2999, kWhite, 0},
    {DisplayState::NoSignal, 3000, kWhite, 16},
};

}  // namespace

void setUp() {}
void tearDown() {}

void test_pattern_output_is_pinned() {
  for (const Sample& s : kSamples) {
    const Frame f = beacon::patternFor(s.state, s.ageMs);
    TEST_ASSERT_EQUAL_UINT8_MESSAGE(s.colour.r, f.colour.r, "red");
    TEST_ASSERT_EQUAL_UINT8_MESSAGE(s.colour.g, f.colour.g, "green");
    TEST_ASSERT_EQUAL_UINT8_MESSAGE(s.colour.b, f.colour.b, "blue");
    TEST_ASSERT_EQUAL_UINT8_MESSAGE(s.intensity, f.intensity, "intensity");
  }
}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_pattern_output_is_pinned);
  return UNITY_END();
}
