#include "display_state.h"
namespace beacon {
DisplayState displayState(bool linkUp, bool applied, int lastAppliedLevel) {
  if (!linkUp) return DisplayState::Offline;
  if (!applied) return DisplayState::NoSignal;
  if (lastAppliedLevel < 0 || lastAppliedLevel > 3) return DisplayState::NoSignal;
  return static_cast<DisplayState>(lastAppliedLevel);
}
}  // namespace beacon
