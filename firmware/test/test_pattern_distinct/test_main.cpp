// Property 11: distinct patterns. Host test, no Arduino.
// Spec: .kiro/specs/beacon-firmware/ (3.1, 3.2, 3.7, 5.10).
#include <unity.h>

#include <cstdint>
#include <vector>

#include "hardware.h"
#include "pattern.h"

using beacon::DisplayState;
using beacon::Frame;

namespace {

constexpr DisplayState kStates[] = {
    DisplayState::Level0,  DisplayState::Level1,  DisplayState::Level2,
    DisplayState::Level3,  DisplayState::Offline, DisplayState::NoSignal,
};
constexpr int kCount = sizeof(kStates) / sizeof(kStates[0]);

// Longer than one full cycle of every pattern (4000, 1000, 334, 4000, 3000 ms).
constexpr uint32_t kTraceMs = 12000;

std::vector<uint8_t> trace(DisplayState state) {
  std::vector<uint8_t> t;
  t.reserve(kTraceMs);
  for (uint32_t k = 0; k < kTraceMs; ++k) {
    t.push_back(beacon::patternFor(state, k).intensity);
  }
  return t;
}

// Colour of a state at the moment it is lit (intensity above 0).
beacon::Rgb litColour(DisplayState state) {
  for (uint32_t k = 0; k < kTraceMs; ++k) {
    const Frame f = beacon::patternFor(state, k);
    if (f.intensity > 0) return f.colour;
  }
  return beacon::Rgb{};
}

bool sameLitColour(DisplayState a, DisplayState b) {
  const auto ca = litColour(a);
  const auto cb = litColour(b);
  return ca.r == cb.r && ca.g == cb.g && ca.b == cb.b;
}

}  // namespace

void test_every_pair_differs_in_pattern(void) {
  for (int i = 0; i < kCount; ++i) {
    for (int j = i + 1; j < kCount; ++j) {
      TEST_ASSERT_TRUE_MESSAGE(trace(kStates[i]) != trace(kStates[j]),
                               "two states share one intensity pattern");
    }
  }
}

void test_only_levels_2_and_3_share_a_colour(void) {
  for (int i = 0; i < kCount; ++i) {
    for (int j = i + 1; j < kCount; ++j) {
      const bool shared = sameLitColour(kStates[i], kStates[j]);
      const bool redPair = (kStates[i] == DisplayState::Level2 &&
                            kStates[j] == DisplayState::Level3);
      // Levels 2 and 3 are both red; the blink rate tells them apart.
      TEST_ASSERT_EQUAL_MESSAGE(redPair, shared, "unexpected colour sharing");
    }
  }
}

void test_no_signal_is_dim_white_with_100ms_blink_every_3s(void) {
  const auto white = litColour(DisplayState::NoSignal);
  TEST_ASSERT_EQUAL_UINT8(255, white.r);
  TEST_ASSERT_EQUAL_UINT8(255, white.g);
  TEST_ASSERT_EQUAL_UINT8(255, white.b);
  for (uint32_t cycle = 0; cycle < 4; ++cycle) {
    const uint32_t base = cycle * 3000;
    for (uint32_t k = 0; k < 3000; ++k) {
      const uint8_t i = beacon::patternFor(DisplayState::NoSignal, base + k).intensity;
      if (k < 100) {
        TEST_ASSERT_GREATER_THAN_UINT8(0, i);
        TEST_ASSERT_LESS_THAN_UINT8(hw::kBrightnessCap, i);  // dim
      } else {
        TEST_ASSERT_EQUAL_UINT8(0, i);
      }
    }
  }
}

void test_no_signal_differs_from_level_0_in_colour_and_pattern(void) {
  TEST_ASSERT_FALSE(sameLitColour(DisplayState::NoSignal, DisplayState::Level0));
  TEST_ASSERT_TRUE(trace(DisplayState::NoSignal) != trace(DisplayState::Level0));
}

void test_level_0_is_steady_green(void) {
  for (uint32_t k = 0; k < kTraceMs; k += 7) {
    const Frame f = beacon::patternFor(DisplayState::Level0, k);
    TEST_ASSERT_EQUAL_UINT8(0, f.colour.r);
    TEST_ASSERT_EQUAL_UINT8(255, f.colour.g);
    TEST_ASSERT_EQUAL_UINT8(0, f.colour.b);
    TEST_ASSERT_EQUAL_UINT8(hw::kBrightnessCap, f.intensity);
  }
}

void test_level_1_breathes_in_yellow(void) {
  uint8_t lo = 255, hi = 0;
  for (uint32_t k = 0; k < hw::kLevel1BreathePeriodMs; ++k) {
    const Frame f = beacon::patternFor(DisplayState::Level1, k);
    TEST_ASSERT_TRUE(f.colour.r > 0 && f.colour.g > 0 && f.colour.b == 0);
    if (f.intensity < lo) lo = f.intensity;
    if (f.intensity > hi) hi = f.intensity;
  }
  TEST_ASSERT_EQUAL_UINT8(0, lo);
  TEST_ASSERT_GREATER_THAN_UINT8(hw::kBrightnessCap / 2, hi);
  // Rises to the middle of the period and falls after it.
  const uint32_t half = hw::kLevel1BreathePeriodMs / 2;
  const uint8_t peak = beacon::patternFor(DisplayState::Level1, half).intensity;
  TEST_ASSERT_GREATER_THAN_UINT8(beacon::patternFor(DisplayState::Level1, 0).intensity, peak);
  TEST_ASSERT_GREATER_THAN_UINT8(
      beacon::patternFor(DisplayState::Level1, hw::kLevel1BreathePeriodMs - 1).intensity, peak);
}

void test_level_1_restarts_from_the_bottom_on_state_change(void) {
  // The caller restarts elapsed at 0 on a state change (3.7), so the pattern
  // depends only on the new state. Level 1 then starts dark and rises.
  TEST_ASSERT_EQUAL_UINT8(0, beacon::patternFor(DisplayState::Level1, 0).intensity);
  TEST_ASSERT_GREATER_THAN_UINT8(0, beacon::patternFor(DisplayState::Level1, 500).intensity);
  // The pattern is a pure function of (state, elapsed): no memory of an earlier state.
  for (DisplayState earlier : kStates) {
    (void)beacon::patternFor(earlier, 1234);
    TEST_ASSERT_EQUAL_UINT8(0, beacon::patternFor(DisplayState::Level1, 0).intensity);
  }
}

void setUp() {}
void tearDown() {}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_every_pair_differs_in_pattern);
  RUN_TEST(test_only_levels_2_and_3_share_a_colour);
  RUN_TEST(test_no_signal_is_dim_white_with_100ms_blink_every_3s);
  RUN_TEST(test_no_signal_differs_from_level_0_in_colour_and_pattern);
  RUN_TEST(test_level_0_is_steady_green);
  RUN_TEST(test_level_1_breathes_in_yellow);
  RUN_TEST(test_level_1_restarts_from_the_bottom_on_state_change);
  return UNITY_END();
}
