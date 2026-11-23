// Host tests for the reconnect backoff (Property 12, Requirement 5.9).
// Deterministic sweeps only.
#include <unity.h>

#include <cstddef>
#include <cstdint>

#include "backoff.h"
#include "hardware.h"

namespace {

// Expected delay for the n-th consecutive failure (0-based): the schedule,
// then the last entry repeats.
uint32_t expected(size_t n) {
  const size_t i = n < hw::kReconnectDelayCount ? n : hw::kReconnectDelayCount - 1;
  return hw::kReconnectDelaysMs[i];
}

bool inSchedule(uint32_t d) {
  for (size_t i = 0; i < hw::kReconnectDelayCount; ++i) {
    if (hw::kReconnectDelaysMs[i] == d) return true;
  }
  return false;
}

}  // namespace

void setUp() {}
void tearDown() {}

// P12: every delay follows the schedule, then the last one repeats.
void test_delays_follow_schedule_then_repeat_last() {
  beacon::Backoff b;
  for (size_t n = 0; n < 50; ++n) {
    const uint32_t d = b.nextDelayMs();
    TEST_ASSERT_TRUE(inSchedule(d));
    TEST_ASSERT_EQUAL_UINT32(expected(n), d);
  }
}

// P12: delays never decrease across consecutive failures.
void test_delays_never_decrease() {
  beacon::Backoff b;
  uint32_t prev = 0;
  for (size_t n = 0; n < 50; ++n) {
    const uint32_t d = b.nextDelayMs();
    TEST_ASSERT_TRUE(d >= prev);
    prev = d;
  }
}

// P12: a connect after any number of failures restarts at the first delay.
void test_reset_after_connect_for_any_failure_count() {
  for (size_t failures = 0; failures <= 20; ++failures) {
    beacon::Backoff b;
    for (size_t i = 0; i < failures; ++i) b.nextDelayMs();
    b.reset();
    for (size_t n = 0; n < 10; ++n) {
      TEST_ASSERT_EQUAL_UINT32(expected(n), b.nextDelayMs());
    }
  }
}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_delays_follow_schedule_then_repeat_last);
  RUN_TEST(test_delays_never_decrease);
  RUN_TEST(test_reset_after_connect_for_any_failure_count);
  return UNITY_END();
}
