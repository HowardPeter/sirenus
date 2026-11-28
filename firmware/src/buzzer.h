// Buzzer driver interface (beacon-rgb-buzzer 2.1, 4.1). Implemented in buzzer.cpp,
// compiled only when BEACON_BUZZER is set. Depends on hardware.h only.
#pragma once

namespace buzzer {

// Puts the pin at the off level. Call before the light starts (3.4).
void start();

// Sound or silence the buzzer. Call on change only.
void set(bool on);

}  // namespace buzzer
