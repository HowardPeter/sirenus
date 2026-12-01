// Property 1: RGB duty cap and trim. Property 2: common anode inversion.
// Host test, no Arduino. Spec: .kiro/specs/beacon-rgb-buzzer/ (1.2, 1.4, 1.5).
// Deterministic sweeps over every colour, intensity (0..cap) and trim value.
#include <unity.h>

#include <cstdint>

#include "hardware.h"
#include "rgb_output.h"

using beacon::polarityDuty;
using beacon::rgbDuty;

namespace {

// FastLED scale8, written out here so the test does not reuse the code under test.
uint8_t scale8(uint8_t value, uint8_t by) {
  return static_cast<uint8_t>((static_cast<uint32_t>(value) * (1u + by)) >> 8);
}

}  // namespace

// P1: duty stays within the cap and within the trim, for every input.
void test_p1_duty_never_exceeds_cap_and_trim() {
  for (uint32_t colour = 0; colour <= 255; ++colour) {
    for (uint32_t intensity = 0; intensity <= hw::kBrightnessCap; ++intensity) {
      for (uint32_t trim = 0; trim <= 255; ++trim) {
        const uint8_t duty = rgbDuty(colour, intensity, trim);
        // Cap scaled by trim, rounded down, same formula as the strip.
        const uint8_t bound = scale8(hw::kBrightnessCap, trim);
        if (duty > hw::kBrightnessCap || duty > bound) {
          TEST_FAIL_MESSAGE("duty above cap or cap*trim");
        }
      }
    }
  }
}

// P1: trim 255 gives the strip's value (colour scaled by intensity) unchanged.
void test_p1_trim_255_equals_strip_value() {
  for (uint32_t colour = 0; colour <= 255; ++colour) {
    for (uint32_t intensity = 0; intensity <= hw::kBrightnessCap; ++intensity) {
      const uint8_t strip = scale8(colour, intensity);
      if (rgbDuty(colour, intensity, 255) != strip) {
        TEST_FAIL_MESSAGE("trim 255 differs from the strip value");
      }
    }
  }
}

// P1 edge: trim 0 turns every colour off.
void test_p1_trim_0_is_off() {
  for (uint32_t colour = 0; colour <= 255; ++colour) {
    for (uint32_t intensity = 0; intensity <= hw::kBrightnessCap; ++intensity) {
      if (rgbDuty(colour, intensity, 0) != 0) {
        TEST_FAIL_MESSAGE("trim 0 gave a non-zero duty");
      }
    }
  }
}

// P1 edges: colour 0 or intensity 0 is off; full colour at the cap stays within the cap.
void test_p1_edges() {
  TEST_ASSERT_EQUAL_UINT8(0, rgbDuty(0, hw::kBrightnessCap, 255));
  TEST_ASSERT_EQUAL_UINT8(0, rgbDuty(255, 0, 255));
  TEST_ASSERT_EQUAL_UINT8(scale8(255, hw::kBrightnessCap),
                          rgbDuty(255, hw::kBrightnessCap, 255));
  TEST_ASSERT_TRUE(rgbDuty(255, hw::kBrightnessCap, 255) <= hw::kBrightnessCap);
}

// P2: common anode output is 255 minus the cathode output; inversion twice is identity.
void test_p2_anode_inverts_and_round_trips() {
  for (uint32_t duty = 0; duty <= 255; ++duty) {
    const uint8_t d = static_cast<uint8_t>(duty);
    TEST_ASSERT_EQUAL_UINT8(d, polarityDuty(d, false));
    TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(255 - duty), polarityDuty(d, true));
    TEST_ASSERT_EQUAL_UINT8(d, polarityDuty(polarityDuty(d, true), true));
  }
}

// P2 edges: duty 0 and 255.
void test_p2_edges() {
  TEST_ASSERT_EQUAL_UINT8(255, polarityDuty(0, true));
  TEST_ASSERT_EQUAL_UINT8(0, polarityDuty(255, true));
  TEST_ASSERT_EQUAL_UINT8(0, polarityDuty(0, false));
  TEST_ASSERT_EQUAL_UINT8(255, polarityDuty(255, false));
}

void setUp() {}
void tearDown() {}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_p1_duty_never_exceeds_cap_and_trim);
  RUN_TEST(test_p1_trim_255_equals_strip_value);
  RUN_TEST(test_p1_trim_0_is_off);
  RUN_TEST(test_p1_edges);
  RUN_TEST(test_p2_anode_inverts_and_round_trips);
  RUN_TEST(test_p2_edges);
  return UNITY_END();
}
