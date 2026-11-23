#include "seq_rule.h"

namespace beacon {

bool shouldApply(const LastApplied& last, const std::string& incidentId, int32_t seq) {
  if (!last.has) return true;
  if (incidentId != last.incidentId) return true;
  return seq >= last.seq;
}

}  // namespace beacon
