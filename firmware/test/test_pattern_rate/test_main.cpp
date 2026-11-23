// Property 9: flash rate and brightness cap. Host test, no Arduino.
// Spec: .kiro/specs/beacon-firmware/ (3.3, 3.4, 3.5).
// Deterministic sweep: every display state, every 1 ms step of the elapsed time.
#include <unity.h>

#include <cstdint>
#include <vector>

#include "hardware.h"
#include "pattern.h"

using beacon::DisplayState;

namespace {

constexpr DisplayState kStates[] = {
    DisplayState::Level0,  DisplayState::Level1,  DisplayState::Level2,
    DisplayState::Level3,  DisplayState::Offline, DisplayState::NoSignal,
};

// Covers whole cycles of every period (4000, 1000, 334, 4000, 3000 ms) and more.
constexpr uint32_t kSweepMs = 60000;
constexpr uint32_t kWindowMs = 1000;

// A rising edge at ms k is intensity 0 at k-1 and above 0 at k. The sample
// before elapsed 0 counts as dark, so the start of a state is an edge too.
// Returns the largest edge count over all windows (s, s + 1000]; the total
// number of edges in the sweep goes to *edgeTotal.
uint32_t maxEdgesInAnyWindow(DisplayState state, uint32_t* edgeTotal) {
  std::vector<uint32_t> prefix(kSweepMs + 1, 0);  // prefix[k] = edges at 0..k
  uint8_t previous = 0;
  for (uint32_t k = 0; k <= kSweepMs; ++k) {
    const uint8_t now = beacon::patternFor(state, k).intensity;
    const uint32_t edge = (previous == 0 && now > 0) ? 1 : 0;
    prefix[k] = (k == 0 ? 0 : prefix[k - 1]) + edge;
    previous = now;
  }
  *edgeTotal = prefix[kSweepMs];
  uint32_t worst = 0;
  for (uint32_t s = 0; s + kWindowMs <= kSweepMs; ++s) {
    const uint32_t count = prefix[s + kWindowMs] - prefix[s];
    if (count > worst) worst = count;
  }
  return worst;
}

}  // namespace

void test_at_most_three_rising_edges_per_second(void) {
  for (DisplayState state : kStates) {
    uint32_t total = 0;
    const uint32_t worst = maxEdgesInAnyWindow(state, &total);
    TEST_ASSERT_LESS_OR_EQUAL_UINT32_MESSAGE(3, worst, "more than 3 edges in 1 s");
  }
}

void test_level_3_flashes_at_the_limit(void) {
  uint32_t total = 0;
  const uint32_t worst = maxEdgesInAnyWindow(DisplayState::Level3, &total);
  // Guards against a vacuous pass: level 3 does flash, right at the limit.
  TEST_ASSERT_EQUAL_UINT32(3, worst);
  TEST_ASSERT_GREATER_THAN_UINT32(1, total);
}

void test_intensity_never_above_cap(void) {
  for (DisplayState state : kStates) {
    for (uint32_t k = 0; k <= kSweepMs; ++k) {
      const uint8_t intensity = beacon::patternFor(state, k).intensity;
      TEST_ASSERT_LESS_OR_EQUAL_UINT8_MESSAGE(hw::kBrightnessCap, intensity,
                                              "intensity above cap");
    }
  }
}

void test_cap_is_64_of_255(void) {
  TEST_ASSERT_EQUAL_UINT8(64, hw::kBrightnessCap);
}

void test_steady_level_0_sits_at_the_cap(void) {
  TEST_ASSERT_EQUAL_UINT8(hw::kBrightnessCap,
                          beacon::patternFor(DisplayState::Level0, 0).intensity);
}

void setUp() {}
void tearDown() {}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_at_most_three_rising_edges_per_second);
  RUN_TEST(test_level_3_flashes_at_the_limit);
  RUN_TEST(test_intensity_never_above_cap);
  RUN_TEST(test_cap_is_64_of_255);
  RUN_TEST(test_steady_level_0_sits_at_the_cap);
  return UNITY_END();
}
