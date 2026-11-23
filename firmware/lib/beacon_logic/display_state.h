// Display state function. Pure C++, no Arduino includes.
// Spec: .kiro/specs/beacon-firmware/ (4.6, 5.3, 5.4, 5.5, 5.6, 5.7).
#pragma once
#include <cstdint>
namespace beacon {
// The first four values equal the signal level, so a level converts by cast.
enum class DisplayState : uint8_t {
  Level0 = 0,
  Level1 = 1,
  Level2 = 2,
  Level3 = 3,
  Offline = 4,
  NoSignal = 5,
};
// Link down gives Offline, whatever was applied before. Link up with nothing
// applied gives NoSignal. Otherwise the last applied level (0..3) is shown.
// `lastAppliedLevel` is read only when `applied` is true and the link is up.
// An out-of-range level with the link up and a message applied gives NoSignal.
DisplayState displayState(bool linkUp, bool applied, int lastAppliedLevel);
}  // namespace beacon
