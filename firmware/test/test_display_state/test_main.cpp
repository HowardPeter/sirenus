// Host tests for the display state function (Property 10,
// Requirements 4.6, 5.3, 5.4, 5.5, 5.6, 5.7).
// Sweeps every history of link and message events up to a fixed length.
#include <unity.h>

#include <vector>

#include "display_state.h"

namespace {

using beacon::DisplayState;
using beacon::displayState;

enum class Ev { LinkUp, LinkDown, Apply0, Apply1, Apply2, Apply3, Clear };
const Ev kEvents[] = {Ev::LinkUp,  Ev::LinkDown, Ev::Apply0, Ev::Apply1,
                      Ev::Apply2, Ev::Apply3,   Ev::Clear};
const int kMaxLen = 6;

struct World {
  bool linkUp = false;  // power-on: no link yet
  bool applied = false;
  int level = 0;
};

void step(World& w, Ev e) {
  switch (e) {
    case Ev::LinkUp: w.linkUp = true; break;
    case Ev::LinkDown: w.linkUp = false; break;
    case Ev::Clear: w.applied = false; break;  // empty payload resets (4.6)
    default:
      w.applied = true;
      w.level = static_cast<int>(e) - static_cast<int>(Ev::Apply0);
  }
}

DisplayState expected(const World& w) {
  if (!w.linkUp) return DisplayState::Offline;
  if (!w.applied) return DisplayState::NoSignal;
  return static_cast<DisplayState>(w.level);
}

void check(const std::vector<Ev>& history) {
  World w;
  for (Ev e : history) step(w, e);
  // The level is stale garbage when nothing is applied; it must not matter.
  int level = w.applied ? w.level : 99;
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(expected(w)),
                          static_cast<uint8_t>(displayState(w.linkUp, w.applied, level)));
}

void sweep(std::vector<Ev>& history, int len) {
  check(history);
  if (len == kMaxLen) return;
  for (Ev e : kEvents) {
    history.push_back(e);
    sweep(history, len + 1);
    history.pop_back();
  }
}

}  // namespace

void test_every_history_matches_the_rule() {
  std::vector<Ev> history;
  sweep(history, 0);
}

void test_link_down_is_offline_whatever_was_applied() {
  for (int level = 0; level <= 3; ++level) {
    TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(DisplayState::Offline),
                            static_cast<uint8_t>(displayState(false, true, level)));
  }
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(DisplayState::Offline),
                          static_cast<uint8_t>(displayState(false, false, 0)));
}

void test_link_up_with_nothing_applied_is_no_signal() {
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(DisplayState::NoSignal),
                          static_cast<uint8_t>(displayState(true, false, 0)));
}

void test_link_up_shows_the_last_applied_level() {
  for (int level = 0; level <= 3; ++level) {
    TEST_ASSERT_EQUAL_UINT8(level, static_cast<uint8_t>(displayState(true, true, level)));
  }
}

void test_out_of_range_level_gives_no_signal() {
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(DisplayState::NoSignal),
                          static_cast<uint8_t>(displayState(true, true, -1)));
  TEST_ASSERT_EQUAL_UINT8(static_cast<uint8_t>(DisplayState::NoSignal),
                          static_cast<uint8_t>(displayState(true, true, 4)));
}

void setUp() {}
void tearDown() {}
int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_every_history_matches_the_rule);
  RUN_TEST(test_link_down_is_offline_whatever_was_applied);
  RUN_TEST(test_link_up_with_nothing_applied_is_no_signal);
  RUN_TEST(test_link_up_shows_the_last_applied_level);
  RUN_TEST(test_out_of_range_level_gives_no_signal);
  return UNITY_END();
}
