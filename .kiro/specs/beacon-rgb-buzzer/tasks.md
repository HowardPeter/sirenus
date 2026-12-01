# Implementation Plan: beacon-rgb-buzzer

## Overview

Work happens in `firmware/` only. Tasks 1 to 3 deliver the RGB light (requirement 1) and its checklist, and work without the buzzer. Task 4 groups the buzzer (requirements 2 and 3); its sub-tasks are optional and can be dropped without changing the light. Behaviour and decisions are in `requirements.md` and `design.md` of this folder; tasks name the design section they follow. Host tests are Unity under `pio test -e native`.

## Tasks

- [x] 1. RGB light build (requirement 1, no buzzer)
  - [x] 1.1 Add the light driver interface and move the strip code behind it
    - New `src/light_driver.h` (start, show a `Frame`) and `src/light_strip.cpp` wrapped by the strip build; `src/led_task.cpp` calls only the interface and no longer includes FastLED
    - Refactor only: the strip lines move unchanged. See design "Light driver interface and the `led_task` boundary"
    - _Requirements: 1.8, 4.2, 4.3_

  - [x] 1.2 Add the pure RGB output helpers
    - New `lib/beacon_logic` unit `rgb_output`: common-anode inversion and per-colour trim after the cap. See design "RGB driver"
    - _Requirements: 1.2, 1.4, 1.5_

  - [x] 1.3 Write host tests for the RGB helpers
    - **Property 1: RGB duty cap and trim**
    - **Property 2: Common anode inversion**
    - New `test/test_rgb_output/`, edges at duty 0 and 255, trim 255 and trim 0
    - _Requirements: 1.2, 1.4, 1.5_

  - [x] 1.4 Add the RGB constants to `include/hardware.h`
    - RGB pins 25/26/27, LEDC channels 0/1/2, common-anode flag (default cathode), three trims (default 255). See design "Build-time settings" and "Arduino core and LEDC API"
    - _Requirements: 4.4, 1.5_

  - [x] 1.5 Implement the RGB driver
    - New `src/light_rgb.cpp` wrapped by `BEACON_LED_RGB`: 8-bit 5 kHz LEDC on explicit channels, duty via the helpers of 1.2, Offline shown at start, one log line with the pin number on attach failure. See design "RGB driver" and "Error Handling"
    - "Off" is a constant pin level. First verify in the pinned core (espressif32 @ 8.0.0, Arduino core 3.x) that max duty gives a constant full-on level; if so use plain duty for both polarities. Otherwise detach and write the fixed level for common anode only; common cathode off is duty 0 and never detaches
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7_

  - [x] 1.6 Add the RGB envs to `platformio.ini`
    - `esp32_rgb` and `esp32_rgb_example` set `BEACON_LED_RGB` and `BEACON_BUZZER` and override `lib_deps` to leave FastLED out; `default_envs` stays `esp32`. Buzzer code is guarded by its flag and is added in task 4
    - If group 4 is dropped, remove `BEACON_BUZZER` from the RGB envs so the checklist result line does not claim a buzzer. See design "Architecture" build matrix
    - _Requirements: 4.1, 4.2, 4.3, 1.8_

  - [x] 1.7 Write a host test that pins `patternFor` output
    - **Property 8: Pattern unchanged**
    - New `test/test_pattern_unchanged/`: fixed expected colour and intensity per display state and sampled ages; existing tests stay unchanged
    - _Requirements: 1.1, 1.7_

- [x] 2. Checkpoint - light build verified
  - Run `pio test -e native`, `pio run -e esp32_example` and `pio run -e esp32_rgb_example`. All pass with no new warnings, and the RGB image has no FastLED objects. Ask the user if questions arise.

- [x] 3. Hardware checklist
  - [x] 3.1 Update `firmware/HARDWARE_CHECKLIST.md`
    - Result line gains board, driver and buzzer fields; step 0 for the RGB build (Offline shows blue; common anode hint; buzzer active-low and passive hints); the nine steps say "the light"
    - Buzzer checks added inside steps 1, 2, 3, 4, 5, 7 and 8 with result lines: step 1 silent at boot and while Offline before the first connection; step 2 about 1 beep/s with the red flash at level 2, and an ack at level 2 within 30 s leaves the beeps running until about 30 s; step 3 about 3 beeps/s at level 3, stopping after about 60 s while the light keeps flashing; step 4 beeps again after a power cycle at level 2; step 5 silent at level 0; step 7 silent while Offline; step 8 beeps again for up to the limit when Wi-Fi returns during level 3 (expected per the known limitation). Checks and result lines each marked "buzzer builds only" so the light checks stand alone; warning to use a 3-pin buzzer module or an NPN transistor, never a bare buzzer on the pin. See design "Hardware checklist"
    - _Requirements: 1.6, 1.7, 2.2, 2.3, 2.4, 2.5, 2.7, 2.8, 2.9, 3.2, 3.3, 3.4_

- [x] 4. Optional buzzer group (requirements 2 and 3). Drop this whole group to ship the light alone; no task above depends on it.
  - [x] 4.1 Add the buzzer constants to `include/hardware.h`
    - Pin 33, type (default active), active-low flag, tone 2 700 Hz, LEDC channel 4, and six timing constants: on time, period and limit for level 2 (100, 1 000, 30 000 ms) and for level 3 (100, 334, 60 000 ms). See design "Build-time settings" and "Buzzer decision function"
    - _Requirements: 4.4, 2.3, 2.4, 2.7, 2.8, 2.9_

  - [x] 4.2 Add the pure buzzer decision function
    - New `lib/beacon_logic` unit `buzzer_pattern`, next to `patternFor`, no Arduino include: display state and State_Age in, on or off out; one rule for levels 2 and 3. See design "Buzzer decision function"
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.9, 2.10, 3.1_

  - [x] 4.3 Write host tests for the buzzer decision function
    - **Property 3: Silent states**
    - **Property 4: Level 2 period and limit**
    - **Property 5: Level 3 period and limit**
    - **Property 6: Decision determinism**
    - **Property 7: Level 3 period is shorter**
    - New `test/test_buzzer_pattern/`: edges at age 0, period boundaries and the limit, for both levels
    - _Requirements: 2.2, 2.3, 2.4, 2.5, 2.9, 2.10, 3.4_

  - [x] 4.4 Implement the buzzer driver
    - New `src/buzzer.cpp` wrapped by `BEACON_BUZZER`: start (pin to the off level) and set on or off; active and passive types, active-low inversion; own pin and channel, independent of the light driver
    - Passive active-low "off" is duty 0 or max duty, whichever the pinned core verifiably holds constant; detach and write the fixed level only if max duty is not verified. See design "Buzzer driver"
    - _Requirements: 2.1, 2.7, 2.8, 4.1_

  - [x] 4.5 Integrate the buzzer into `led_task`
    - Buzzer `start()` runs first in `led_task::start()`; each 20 ms frame passes the display state and the State_Age it already has to the decision function, and the pin is written only when the answer changes; `main.cpp`, `led::setState` and the one-byte state stay unchanged in every build; no new task and no blocking call. See design "Buzzer driver"
    - _Requirements: 2.1, 2.6, 3.1, 3.4_

- [x] 5. Checkpoint - buzzer group verified (skip if task 4 is dropped)
  - Run `pio test -e native`, `pio run -e esp32_example` and `pio run -e esp32_rgb_example`; also build once with only `BEACON_BUZZER` set. Build `esp32_example` and confirm the default image has no buzzer symbols. Ask the user if questions arise.

- [ ] 6. Owner hardware run (manual, not an agent task)
  - The owner flashes the RGB env, runs the updated `firmware/HARDWARE_CHECKLIST.md` on the kit, and pastes the result lines into the handbook experiment log. Trim, polarity, buzzer type and timing values are tuned here.
  - _Requirements: 1.4, 1.5, 1.7, 2.3, 2.4, 2.5, 2.7, 2.8, 2.9, 3.2, 3.3_

## Notes

None.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "1.4"] },
    { "id": 1, "tasks": ["1.3", "1.5", "1.7"] },
    { "id": 2, "tasks": ["1.6"] },
    { "id": 3, "tasks": ["3.1", "4.1"] },
    { "id": 4, "tasks": ["4.2", "4.4"] },
    { "id": 5, "tasks": ["4.3", "4.5"] }
  ]
}
```
