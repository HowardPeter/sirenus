# Requirements Document

## Introduction

This spec lets the owner's ESP32 kit act as the Beacon. The kit has one plain RGB LED and a buzzer, not a WS2812 strip. The spec adds an RGB LED build and an optional buzzer build of the Firmware. The buzzer follows "fear is data": sound depends only on the Display_State and on how long it has lasted (State_Age), the same clock the light uses, so each beep starts with a red flash. Brief: `docs/briefs/m6-beacon-rgb-buzzer.md`.

It builds on `beacon-firmware` without editing it. Level patterns, Signal_Message rules, Offline_State, No_Signal_State and the brightness cap come from that spec. The contract `contracts/device-signal` is unchanged. The buzzer does not silence on ack, because the signal carries no ack. Each beeping level stops after a time limit instead.
Known limitation, accepted by the owner: State_Age restarts on every Display_State change, Offline_State included. A Wi-Fi drop and return during level 2 or 3 therefore restarts the beeps for up to that level's limit, even after an ack. The spec does not track incidents to avoid it.

Requirement 1 is the light and must work alone. Requirements 2 and 3 are the buzzer and can be dropped without changing requirement 1.

## Glossary

- **Beacon**, **Firmware**, **Level_Pattern**, **Offline_State**, **No_Signal_State**: as defined in `beacon-firmware`.
- **Strip_Build**: The Firmware build that drives the WS2812 strip. It is the default build.
- **RGB_Build**: The Firmware build that drives one RGB LED instead of the strip.
- **RGB_Light**: The single RGB LED of the kit.
- **Buzzer**: The sound element of the kit, active or passive.
- **Display_State**: One of level 0, level 1, level 2, level 3, Offline_State or No_Signal_State.
- **State_Age**: Milliseconds since the Beacon last changed its Display_State. The light and the Buzzer use it, as in `beacon-firmware` 3.7, which this spec leaves unchanged.

## Requirements

### Requirement 1: RGB LED as the Beacon light

**User Story:** As the owner, I want the Beacon to run on my RGB LED, so that I can test the whole light path on the kit I have today.

#### Acceptance Criteria

1. WHERE the Firmware is built as the RGB_Build, THE Beacon SHALL show every Display_State on the RGB_Light with the same Level_Pattern, timing and flash limit as `beacon-firmware` 3.1 to 3.4 and 5.10.
2. WHERE the Firmware is built as the RGB_Build, THE Beacon SHALL keep the RGB_Light at or below the brightness cap of `beacon-firmware` 3.5.
3. WHERE the Firmware is built as the RGB_Build, THE Beacon SHALL keep its animation running without gaps while it waits for the network, as in `beacon-firmware` 3.6.
4. WHERE the RGB_Light is common anode, THE Beacon SHALL show the same colours as with a common cathode LED.
5. WHERE a per-colour trim is set, THE Beacon SHALL scale that colour's brightness by the trim after the cap.
6. WHEN the Firmware starts as the RGB_Build, THE Beacon SHALL show the Offline_State until the first successful connection, as in `beacon-firmware` 5.3.
7. WHERE the Firmware is built as the RGB_Build, THE Beacon SHALL show the six Display_States so that no two look the same on one LED.
8. WHERE no RGB or buzzer option is set, THE Beacon SHALL behave as under `beacon-firmware`, with no buzzer and no RGB_Light output.

### Requirement 2: Buzzer sound per level

**User Story:** As the owner, I want the Beacon to make a sound that grows with the level, so that the physical device adds urgency without a rule outside the signal.

#### Acceptance Criteria

1. WHERE the Firmware is built without the buzzer option, THE Beacon SHALL leave the Buzzer pin untouched and run no buzzer code.
2. WHILE the Display_State is level 0, level 1, Offline_State or No_Signal_State, THE Buzzer SHALL stay silent.
3. WHILE the Display_State is level 2 and State_Age is below the configured level 2 limit (default 30 000 ms), THE Buzzer SHALL repeat the configured beep on time and period (default 100 ms on every 1 000 ms).
4. WHILE the Display_State is level 3 and State_Age is below the configured level 3 limit (default 60 000 ms), THE Buzzer SHALL repeat the configured beep on time and period (default 100 ms on every 334 ms).
5. WHILE the Display_State is level 3 and State_Age is at or above the configured level 3 limit, THE Buzzer SHALL stay silent and the light SHALL keep its level 3 pattern.
6. WHILE the Buzzer sounds, THE Beacon SHALL keep the light animation and the network handling running without gaps.
7. WHERE the Buzzer is passive, THE Buzzer SHALL sound at the configured tone (default 2 700 Hz) without changing the RGB_Light flicker rate.
8. WHERE the Buzzer module sounds on a low pin level, THE Buzzer SHALL sound and stay silent at the same times as an active-high module.
9. WHILE the Display_State is level 2 and State_Age is at or above the configured level 2 limit, THE Buzzer SHALL stay silent and the light SHALL keep its level 2 pattern.
10. THE Buzzer SHALL use a level 3 beep period shorter than the level 2 beep period.

### Requirement 3: Buzzer clock
**User Story:** As the owner, I want the sound to share the light's clock, so that each beep starts with a red flash and nothing else needs tracking.
#### Acceptance Criteria
1. THE Buzzer SHALL use State_Age, the same value the light uses, as its only time input.
2. WHEN the Display_State changes, including a return from Offline_State or No_Signal_State, THE Buzzer SHALL start the beeps of the new Display_State from State_Age zero.
3. WHEN the Beacon reboots, THE Buzzer SHALL start the beeps of the first Display_State it applies from State_Age zero.
4. WHEN the Beacon starts, THE Buzzer SHALL stay silent until the first Display_State is applied.

### Requirement 4: Choice at build time

**User Story:** As the owner, I want to pick the light and the buzzer when I build, so that one code base serves both kits.

#### Acceptance Criteria

1. THE Firmware SHALL choose the light type (strip or RGB_Light) and the Buzzer (on or off) independently at build time and not at run time.
2. WHERE no RGB or buzzer option is set, THE Firmware SHALL build as the Strip_Build.
3. THE Firmware SHALL drive one light type only in one build.
4. THE Firmware SHALL take the RGB pins, the common anode setting, the trims, the Buzzer pin, type, polarity and tone, and the Buzzer timings per level (on time, period and limit for level 2 and for level 3), from fixed settings in code, as in `beacon-firmware` 6.3.

## Changes to `beacon-firmware`

Referenced by ID, never edited in place:

- Glossary "Beacon": a WS2812 strip or one RGB LED chosen at build time, with an optional Buzzer.
- 3.5: applies to whichever light the build drives.
- 3.6: also covers the Buzzer.
- 6.3: extended by the settings in 4.4 of this spec.
- Design "Hardware constants": extended by the same settings.
- Design libraries: the strip library is used by the Strip_Build only.
