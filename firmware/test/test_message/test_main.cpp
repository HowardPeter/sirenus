// Host tests for the signal message parser (Property 8, Requirements 4.5).
// Sweeps the contract examples at run time. `pio test` runs from firmware/.
#include <unity.h>

#include <dirent.h>

#include <algorithm>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>

#include "message.h"

namespace {

const char* const kExamples = "../contracts/device-signal/v0/examples/";

std::vector<std::string> listJson(const std::string& dir) {
  std::vector<std::string> names;
  DIR* d = opendir(dir.c_str());
  if (d == nullptr) return names;
  while (dirent* e = readdir(d)) {
    std::string n = e->d_name;
    if (n.size() > 5 && n.compare(n.size() - 5, 5, ".json") == 0) names.push_back(n);
  }
  closedir(d);
  std::sort(names.begin(), names.end());
  return names;
}

std::string slurp(const std::string& path) {
  std::ifstream in(path, std::ios::binary);
  std::stringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

beacon::Message sentinel() {
  beacon::Message m;
  m.level = 2;
  m.incidentId = "sentinel";
  m.seq = 42;
  return m;
}

}  // namespace

void test_valid_examples_are_accepted() {
  std::vector<std::string> files = listJson(std::string(kExamples) + "valid/");
  TEST_ASSERT_TRUE_MESSAGE(!files.empty(), "no valid examples found; contract folder missing?");
  for (const std::string& f : files) {
    std::string body = slurp(std::string(kExamples) + "valid/" + f);
    beacon::Message m;
    TEST_ASSERT_TRUE_MESSAGE(beacon::parseMessage(body.c_str(), body.size(), m), f.c_str());
    TEST_ASSERT_TRUE_MESSAGE(m.level >= 0 && m.level <= 3, f.c_str());
    TEST_ASSERT_TRUE_MESSAGE(m.seq >= 1, f.c_str());
    TEST_ASSERT_TRUE_MESSAGE(!m.incidentId.empty(), f.c_str());
  }
}

// P8: every invalid example is rejected and leaves the output untouched.
void test_invalid_examples_are_rejected_and_change_nothing() {
  std::vector<std::string> files = listJson(std::string(kExamples) + "invalid/");
  TEST_ASSERT_TRUE_MESSAGE(!files.empty(), "no invalid examples found; contract folder missing?");
  for (const std::string& f : files) {
    std::string body = slurp(std::string(kExamples) + "invalid/" + f);
    beacon::Message m = sentinel();
    TEST_ASSERT_FALSE_MESSAGE(beacon::parseMessage(body.c_str(), body.size(), m), f.c_str());
    TEST_ASSERT_EQUAL_INT_MESSAGE(2, m.level, f.c_str());
    TEST_ASSERT_EQUAL_STRING_MESSAGE("sentinel", m.incidentId.c_str(), f.c_str());
    TEST_ASSERT_EQUAL_INT32_MESSAGE(42, m.seq, f.c_str());
  }
}

void test_unknown_version_and_unknown_field_are_rejected() {
  const char* cases[] = {
      R"({"schemaVersion":"1","level":2,"incidentId":"a","seq":1,"at":"2026-11-19T08:15:42Z"})",
      R"({"schemaVersion":"0","level":2,"incidentId":"a","seq":1,"at":"2026-11-19T08:15:42Z","x":1})",
  };
  for (const char* c : cases) {
    beacon::Message m = sentinel();
    TEST_ASSERT_FALSE_MESSAGE(beacon::parseMessage(c, std::string(c).size(), m), c);
    TEST_ASSERT_EQUAL_INT32(42, m.seq);
  }
}

void test_malformed_input_is_rejected() {
  beacon::Message m = sentinel();
  TEST_ASSERT_FALSE(beacon::parseMessage(nullptr, 0, m));
  TEST_ASSERT_FALSE(beacon::parseMessage("", 0, m));
  TEST_ASSERT_FALSE(beacon::parseMessage("not json", 8, m));
  TEST_ASSERT_FALSE(beacon::parseMessage("[]", 2, m));
  TEST_ASSERT_EQUAL_STRING("sentinel", m.incidentId.c_str());
}

void setUp() {}
void tearDown() {}

int main(int, char**) {
  UNITY_BEGIN();
  RUN_TEST(test_valid_examples_are_accepted);
  RUN_TEST(test_invalid_examples_are_rejected_and_change_nothing);
  RUN_TEST(test_unknown_version_and_unknown_field_are_rejected);
  RUN_TEST(test_malformed_input_is_rejected);
  return UNITY_END();
}
