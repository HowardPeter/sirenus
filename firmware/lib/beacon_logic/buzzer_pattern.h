// Buzzer decision function. Pure C++, no Arduino includes.
// Spec: .kiro/specs/beacon-rgb-buzzer/design.md, "Buzzer decision function"
// (2.2, 2.3, 2.4, 2.5, 2.9, 2.10, 3.1).
#pragma once

#include <cstdint>

#include "display_state.h"

namespace beacon {

// True when the buzzer should sound. `elapsedMs` is the State_Age that
// patternFor gets. Levels 0, 1, Offline and No_Signal are always silent.
// Levels 2 and 3 sound at the start of each period for "on" ms, until the
// level's limit. Polarity is not handled here.
bool buzzerOn(DisplayState state, uint32_t elapsedMs);

}  // namespace beacon
