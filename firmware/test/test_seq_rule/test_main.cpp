// Host tests for the seq rule (Properties 7 and 8, Requirements 4.1 to 4.6).
// Deterministic sweeps only. The "step" helper plays the caller's part: parse,
// apply or skip, update the last applied pair, clear it on an empty payload.
#include <unity.h>

#include <cstdint>
#include <string>
#include <vector>

#include "message.h"
#include "seq_rule.h"

namespace {

const int32_t kMax = 2147483647;

std::string payload(const std::string& id, int32_t seq) {
  return "{\"schemaVersion\":\"0\",\"level\":2,\"incidentId\":\"" + id + "\",\"seq\":" +
         std::to_string(seq) + ",\"at\":\"2026-11-19T08:15:42Z\"}";
}

// Returns true when the payload was applied.
bool step(beacon::LastApplied& last, const std::string& body) {
  if (body.empty()) {
    last = beacon::LastApplied();
    return false;
  }
  beacon::Message m;
  if (!beacon::parseMessage(body.c_str(), body.size(), m)) return false;
  if (!beacon::shouldApply(last, m.incidentId, m.seq)) return false;
  last.has = true;
  last.incidentId = m.incidentId;
  last.seq = m.seq;
  return true;
}

const std::vector<std::string> kIds = {"a", "b", "inc-0001"};
const std::vector<int32_t> kSeqs = {1, 2, 3, 1000, kMax - 1, kMax};

}  // namespace

// P7, 4.1: nothing applied yet, every valid message is applied.
void test_applies_when_nothing_applied() {
  beacon::LastApplied last;
  for (const std::string& id : kIds)
    for (int32_t s : kSeqs) TEST_ASSERT_TRUE(beacon::shouldApply(last, id, s));
}

// P7, 4.2 to 4.4: applied exactly when the id differs or seq >= last seq.
void test_pairwise_sweep() {
  for (const std::string& lid : kIds)
    for (int32_t ls : kSeqs)
      for (const std::string& id : kIds)
        for (int32_t s : kSeqs) {
          beacon::LastApplied last;
          last.has = true;
          last.incidentId = lid;
          last.seq = ls;
          bool expected = (id != lid) || (s >= ls);
          TEST_ASSERT_EQUAL_MESSAGE(expected, beacon::shouldApply(last, id, s),
                                    (lid + "/" + std::to_string(ls) + " -> " + id + "/" +
                                     std::to_string(s)).c_str());
          // The rule never modifies `last`.
          TEST_ASSERT_TRUE(last.has);
          TEST_ASSERT_EQUAL_STRING(lid.c_str(), last.incidentId.c_str());
          TEST_ASSERT_EQUAL_INT32(ls, last.seq);
        }
}

// P7: every sequence of 4 events over a small alphabet, against a reference model.
// The first alphabet entry is the empty payload; the others are valid messages.
void test_event_sequences_match_reference_model() {
  struct Ev {
    bool empty;
    std::string id;
    int32_t seq;
  };
  std::vector<Ev> alphabet = {{true, "", 0}};
  for (const std::string& id : {std::string("a"), std::string("b")})
    for (int32_t s : {1, 2, 3}) alphabet.push_back({false, id, s});

  for (const Ev& e1 : alphabet)
    for (const Ev& e2 : alphabet)
      for (const Ev& e3 : alphabet)
        for (const Ev& e4 : alphabet) {
          beacon::LastApplied last;
          bool has = false;
          std::string mid;
          int32_t mseq = 0;
          for (const Ev* e : {&e1, &e2, &e3, &e4}) {
            bool applied = step(last, e->empty ? std::string() : payload(e->id, e->seq));
            bool expected = false;
            if (e->empty) {
              has = false;
              mid.clear();
              mseq = 0;
            } else {
              expected = !has || e->id != mid || e->seq >= mseq;
              if (expected) {
                has = true;
                mid = e->id;
                mseq = e->seq;
              }
            }
            TEST_ASSERT_EQUAL(expected, applied);
            TEST_ASSERT_EQUAL(has, last.has);
            TEST_ASSERT_EQUAL_STRING(mid.c_str(), last.incidentId.c_str());
            TEST_ASSERT_EQUAL_INT32(mseq, last.seq);
          }
        }
}

// P7, 4.6: after an empty payload even a lower seq of the old incident applies.
void test_empty_payload_resets() {
  beacon::LastApplied last;
  TEST_ASSERT_TRUE(step(last, payload("a", 5)));
  TEST_ASSERT_FALSE(step(last, payload("a", 4)));
  TEST_ASSERT_FALSE(step(last, std::string()));
  TEST_ASSERT_FALSE(last.has);
  TEST_ASSERT_EQUAL_STRING("", last.incidentId.c_str());
  TEST_ASSERT_EQUAL_INT32(0, last.seq);
  TEST_ASSERT_TRUE(step(last, payload("a", 4)));
  TEST_ASSERT_EQUAL_INT32(4, last.seq);
}

// 4.4: a lower seq keeps the last applied id and seq.
void test_lower_seq_keeps_last() {
  beacon::LastApplied last;
  TEST_ASSERT_TRUE(step(last, payload("a", 7)));
  TEST_ASSERT_FALSE(step(last, payload("a", 6)));
  TEST_ASSERT_EQUAL_STRING("a", last.incidentId.c_str());
  TEST_ASSERT_EQUAL_INT32(7, last.seq);
}

// P8, 4.5: invalid input of every kind leaves the last applied pair unchanged,
// including input that would otherwise be applied (new incident, higher seq).
void test_invalid_input_leaves_last_unchanged() {
  const std::string good = payload("b", 9);
  std::vector<std::string> bad = {
      "not json",
      "[]",
      "{}",
      "{\"schemaVersion\":\"1\",\"level\":2,\"incidentId\":\"c\",\"seq\":99,\"at\":\"2026-11-19T08:15:42Z\"}",
      "{\"schemaVersion\":\"0\",\"level\":2,\"incidentId\":\"c\",\"seq\":99,\"at\":\"2026-11-19T08:15:42Z\",\"x\":1}",
      "{\"schemaVersion\":\"0\",\"level\":4,\"incidentId\":\"c\",\"seq\":99,\"at\":\"2026-11-19T08:15:42Z\"}",
      "{\"schemaVersion\":\"0\",\"level\":2,\"incidentId\":\"c\",\"seq\":0,\"at\":\"2026-11-19T08:15:42Z\"}",
      "{\"schemaVersion\":\"0\",\"level\":2,\"incidentId\":\"c\",\"seq\":99}",
      good.substr(0, good.size() - 1),
  };
  for (int withState = 0; withState < 2; ++withState) {
    for (const std::string& b : bad) {
      beacon::LastApplied last;
      if (withState) TEST_ASSERT_TRUE(step(last, payload("a", 5)));
      bool had = last.has;
      TEST_ASSERT_FALSE_MESSAGE(step(last, b), b.c_str());
      TEST_ASSERT_EQUAL_MESSAGE(had, last.has, b.c_str());
      TEST_ASSERT_EQUAL_STRING_MESSAGE(withState ? "a" : "", last.incidentId.c_str(), b.c_str());
      TEST_ASSERT_EQUAL_INT32_MESSAGE(withState ? 5 : 0, last.seq, b.c_str());
    }
  }
}

void setUp() {}
void tearDown() {}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_applies_when_nothing_applied);
  RUN_TEST(test_pairwise_sweep);
  RUN_TEST(test_event_sequences_match_reference_model);
  RUN_TEST(test_empty_payload_resets);
  RUN_TEST(test_lower_seq_keeps_last);
  RUN_TEST(test_invalid_input_leaves_last_unchanged);
  return UNITY_END();
}
