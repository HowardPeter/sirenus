// LED task. Spec: .kiro/specs/beacon-firmware/design.md, "Non-blocking animation" (3.6).
// The network code writes the display state; the LED task only reads it.
#pragma once
#include "display_state.h"

namespace led {

// Sets up FastLED (with the power limit) and starts the animation task.
// Call once from setup(). The strip shows Offline until a state is set (5.3).
void start();

// Publishes the display state. One atomic byte, no lock. Safe from any task.
void setState(beacon::DisplayState state);

}  // namespace led
