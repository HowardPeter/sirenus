// Seq rule. Pure C++, no Arduino includes.
// Spec: .kiro/specs/beacon-firmware/ (4.1, 4.2, 4.3, 4.4, 4.6).
#pragma once

#include <cstdint>
#include <string>

namespace beacon {

// The last applied incident id and seq. `has` is false after power-on and after
// an empty payload; the caller clears it on an empty payload (4.6).
struct LastApplied {
  bool has = false;
  std::string incidentId;
  int32_t seq = 0;
};

// Returns true when a valid message with `incidentId` and `seq` must be applied:
// nothing applied yet (4.1), a different incident id (4.2), or the same id with
// a seq equal to or higher than the last (4.3). Returns false for the same id
// with a lower seq (4.4). Never modifies `last`; the caller updates it on apply.
bool shouldApply(const LastApplied& last, const std::string& incidentId, int32_t seq);

}  // namespace beacon
