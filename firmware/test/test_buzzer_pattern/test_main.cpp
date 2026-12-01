// Properties 3 to 7: buzzer decision function.
// Host test, no Arduino. Spec: .kiro/specs/beacon-rgb-buzzer/ (2.2, 2.3, 2.4, 2.5, 2.9, 2.10, 3.4).
// Deterministic sweeps over every display state and State_Age, with edges at
// age 0, each period boundary and the limit.
#include <unity.h>
#include <cstdint>
#include "buzzer_pattern.h"
#include "hardware.h"
using beacon::buzzerOn;
using beacon::DisplayState;
namespace {
// Expected answer written without the modulo of the code under test:
// position inside the period = age - period * (age / period).
bool expected(uint32_t age, uint32_t onMs, uint32_t periodMs, uint32_t limitMs) {
  if (age >= limitMs) return false;
  const uint32_t pos = age - periodMs * (age / periodMs);
  return pos < onMs;
}
bool expected2(uint32_t age) {
  return expected(age, hw::kBuzzerLevel2OnMs, hw::kBuzzerLevel2PeriodMs,
                  hw::kBuzzerLevel2LimitMs);
}
bool expected3(uint32_t age) {
  return expected(age, hw::kBuzzerLevel3OnMs, hw::kBuzzerLevel3PeriodMs,
                  hw::kBuzzerLevel3LimitMs);
}
}  // namespace

// P3: levels 0, 1, Offline and No_Signal are silent at every age.
void test_p3_silent_states() {
  const DisplayState silent[] = {DisplayState::Level0, DisplayState::Level1,
                                 DisplayState::Offline, DisplayState::NoSignal};
  for (const DisplayState s : silent) {
    for (uint32_t age = 0; age <= 120000; ++age) {
      if (buzzerOn(s, age)) TEST_FAIL_MESSAGE("silent state sounded");
    }
    TEST_ASSERT_FALSE(buzzerOn(s, UINT32_MAX));
  }
}

// P4: level 2 is on exactly in the on-part of each period, off at and past the limit.
void test_p4_level2_sweep() {
  for (uint32_t age = 0; age <= hw::kBuzzerLevel2LimitMs + 5000; ++age) {
    if (buzzerOn(DisplayState::Level2, age) != expected2(age)) {
      TEST_FAIL_MESSAGE("level 2 differs from expected");
    }
  }
}

// P4 edges: age 0, on-time boundary, period boundary, limit.
void test_p4_level2_edges() {
  const uint32_t on = hw::kBuzzerLevel2OnMs;
  const uint32_t period = hw::kBuzzerLevel2PeriodMs;
  const uint32_t limit = hw::kBuzzerLevel2LimitMs;
  TEST_ASSERT_TRUE(buzzerOn(DisplayState::Level2, 0));
  TEST_ASSERT_TRUE(buzzerOn(DisplayState::Level2, on - 1));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level2, on));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level2, period - 1));
  TEST_ASSERT_TRUE(buzzerOn(DisplayState::Level2, period));
  TEST_ASSERT_TRUE(buzzerOn(DisplayState::Level2, period + on - 1));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level2, period + on));
  TEST_ASSERT_EQUAL(expected2(limit - 1), buzzerOn(DisplayState::Level2, limit - 1));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level2, limit));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level2, limit + 1));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level2, UINT32_MAX));
}

// P4 edge: a period that starts at the limit is silent, not a last beep.
void test_p4_limit_on_period_start_is_off() {
  const uint32_t period = hw::kBuzzerLevel2PeriodMs;
  const uint32_t limit = hw::kBuzzerLevel2LimitMs;
  const uint32_t start = ((limit + period - 1) / period) * period;  // first period start >= limit
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level2, start));
}

// P5: level 3 is on exactly in the on-part of each period, off at and past the limit.
void test_p5_level3_sweep() {
  for (uint32_t age = 0; age <= hw::kBuzzerLevel3LimitMs + 5000; ++age) {
    if (buzzerOn(DisplayState::Level3, age) != expected3(age)) {
      TEST_FAIL_MESSAGE("level 3 differs from expected");
    }
  }
}

// P5 edges: age 0, on-time boundary, period boundary, limit.
void test_p5_level3_edges() {
  const uint32_t on = hw::kBuzzerLevel3OnMs;
  const uint32_t period = hw::kBuzzerLevel3PeriodMs;
  const uint32_t limit = hw::kBuzzerLevel3LimitMs;
  TEST_ASSERT_TRUE(buzzerOn(DisplayState::Level3, 0));
  TEST_ASSERT_TRUE(buzzerOn(DisplayState::Level3, on - 1));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level3, on));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level3, period - 1));
  TEST_ASSERT_TRUE(buzzerOn(DisplayState::Level3, period));
  TEST_ASSERT_TRUE(buzzerOn(DisplayState::Level3, 2 * period + on - 1));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level3, 2 * period + on));
  TEST_ASSERT_EQUAL(expected3(limit - 1), buzzerOn(DisplayState::Level3, limit - 1));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level3, limit));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level3, limit + 1));
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level3, UINT32_MAX));
}

// P5 edge: a period that starts at or after the limit is silent.
void test_p5_limit_on_period_start_is_off() {
  const uint32_t period = hw::kBuzzerLevel3PeriodMs;
  const uint32_t limit = hw::kBuzzerLevel3LimitMs;
  const uint32_t start = ((limit + period - 1) / period) * period;  // first period start >= limit
  TEST_ASSERT_FALSE(buzzerOn(DisplayState::Level3, start));
}

// P6: repeated and interleaved calls give the same answer for the same input.
void test_p6_determinism() {
  const DisplayState all[] = {DisplayState::Level0,  DisplayState::Level1,
                              DisplayState::Level2,  DisplayState::Level3,
                              DisplayState::Offline, DisplayState::NoSignal};
  static bool first[6][2000];
  for (int i = 0; i < 6; ++i) {
    for (uint32_t age = 0; age < 2000; ++age) first[i][age] = buzzerOn(all[i], age);
  }
  // Second pass in reverse order of both state and age, with other calls between.
  for (int i = 5; i >= 0; --i) {
    for (uint32_t age = 2000; age-- > 0;) {
      (void)buzzerOn(DisplayState::Level3, age * 7);
      if (buzzerOn(all[i], age) != first[i][age]) TEST_FAIL_MESSAGE("answer changed");
    }
  }
}

// P7: the level 3 beep period is shorter than the level 2 period.
void test_p7_level3_period_shorter() {
  TEST_ASSERT_TRUE(hw::kBuzzerLevel3PeriodMs < hw::kBuzzerLevel2PeriodMs);
}

void setUp() {}
void tearDown() {}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_p3_silent_states);
  RUN_TEST(test_p4_level2_sweep);
  RUN_TEST(test_p4_level2_edges);
  RUN_TEST(test_p4_limit_on_period_start_is_off);
  RUN_TEST(test_p5_level3_sweep);
  RUN_TEST(test_p5_level3_edges);
  RUN_TEST(test_p5_limit_on_period_start_is_off);
  RUN_TEST(test_p6_determinism);
  RUN_TEST(test_p7_level3_period_shorter);
  return UNITY_END();
}
