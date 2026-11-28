// Light driver interface. Spec: .kiro/specs/beacon-rgb-buzzer/design.md,
// "Light driver interface and the led_task boundary".
// Exactly one driver source is compiled per build; led_task calls only these two.
#pragma once

#include "pattern.h"

namespace light {

// Attach the output and show the Offline frame at once (1.6).
void start();

// Turn one Frame into pin output. Must not block.
void show(const beacon::Frame& frame);

}  // namespace light
