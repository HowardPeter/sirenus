// Signal message parser. Pure C++, no Arduino includes.
// Fields and ranges: contracts/device-signal/v0/schema.json. Spec: .kiro/specs/beacon-firmware/ (4.5).
#pragma once

#include <cstddef>
#include <cstdint>
#include <string>

namespace beacon {

struct Message {
  int level = 0;  // 0..3
  std::string incidentId;
  int32_t seq = 0;  // 1..2147483647
};

// Parses one payload. Returns true and fills `out` only for a message that
// satisfies the contract envelope; otherwise returns false and leaves `out`
// unchanged. `at` is checked for presence, string type and a trailing 'Z' only.
bool parseMessage(const char* payload, size_t length, Message& out);

}  // namespace beacon
