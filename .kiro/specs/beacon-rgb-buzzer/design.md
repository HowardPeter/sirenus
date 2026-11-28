# Design Document

## Overview

This spec adds a second light driver (one RGB LED) and an optional buzzer to the Beacon firmware in `firmware/`. It changes nothing in `services/`, `contracts/device-signal` or `infra/`. Behaviour comes from `requirements.md` in this folder. Everything the Beacon already does (parser, seq rule, display state, `patternFor`, brightness cap, backoff) comes from `beacon-firmware` and is reused as is. Brief: `docs/briefs/m6-beacon-rgb-buzzer.md`.

Decisions that shape everything else:

- **The seam is one small driver interface, not `#ifdef` inside `led_task`.** `led_task` keeps the task, the 20 ms clock and the state. A driver only turns a `Frame` into pin output. Reason: `beacon-firmware` 3.6 (no freeze during a TLS connect) then holds for every driver and for the buzzer with no new task (1.3, 2.6).
- **Light driver and buzzer are chosen at compile time by source selection, independently.** Each build compiles one light driver source and, if asked, the buzzer source (4.1, 4.3). Reason: unused code and its library are absent from the image, and the buzzer pin is never touched without the flag (2.1).
- **New decisions live in pure functions in `lib/beacon_logic`**, next to `patternFor`, so the host run covers them. The Arduino shell stays a thin wrapper.
- **The buzzer uses the light's State_Age.** It gets the same value `patternFor` gets (`beacon-firmware` 3.7), so there is no second clock, no incident tracking and no new value passed to `led_task` (3.1). Reason: each beep then starts with a red flash, and the state stays as small as it is today.
- **Known limitation, accepted by the owner (28/11):** State_Age restarts on every Display_State change, Offline included, so a Wi-Fi drop and return during level 2 or 3 restarts the beeps for up to that level's limit, even after an ack (3.2). Reason: drops are rare in the demo, the light shows blue Offline at the same time, and avoiding it would need incident tracking in `main.cpp`. No incident tracking is added.

## Architecture

```mermaid
flowchart LR
  MAIN[main.cpp<br/>parsed signal, link] -->|one-byte display state,<br/>unchanged| LT[led_task<br/>20 ms loop, State_Age]
  LT --> PF[patternFor<br/>unchanged]
  PF -->|Frame| LD{{light driver}}
  LD --> S[strip driver<br/>FastLED, default]
  LD --> R[RGB driver<br/>LEDC PWM]
  LT -->|display state,<br/>State_Age| BP[buzzer decision<br/>pure, new]
  BP -->|on/off, on change only| BZ{{buzzer driver}}
  BZ --> A[active: GPIO level]
  BZ --> P[passive: LEDC tone]
```

Build matrix, selected by two independent flags in `platformio.ini`:

| Env | Flags | Light | Buzzer |
| --- | --- | --- | --- |
| `esp32`, `esp32_example` (existing) | none | strip | none |
| `esp32_rgb` | `BEACON_LED_RGB`, `BEACON_BUZZER` | RGB LED | yes |
| `esp32_rgb_example` | same, plus the example-secrets flag | RGB LED | yes |

`default_envs` stays `esp32` (4.2). The flags do not constrain each other: the buzzer flag alone gives a strip build with a buzzer, and the RGB flag alone gives an RGB build without one. No such env is defined by default, and none is rejected at compile time. Only the no-flag build has neither RGB output nor buzzer (1.8). The buzzer driver uses its own pin and its own LEDC channel and never calls into the RGB driver, so it works with either light.

## Components and Interfaces

### Arduino core and LEDC API (1.1, 2.7)

`espressif32 @ 8.0.0` ships Arduino core 3.3.12 (IDF 5.5.5), per the [platform 8.0.0 release notes](https://github.com/platformio/platform-espressif32/releases/tag/v8.0.0). The 2.x calls (`ledcSetup`, `ledcAttachPin`) are not used. Every LEDC pin, RGB and buzzer, is attached with the 3.x call that takes pin, frequency, resolution and an explicit channel. Reason: the automatic allocator hands out the lowest free channel, so the channel, and with it the timer, would depend on start order. With explicit channels the mapping is fixed.

All channel numbers are constants in `hardware.h`: RGB 0, 1, 2 and buzzer 4. On the original ESP32 the low-speed LEDC timer is picked from the channel number: channels 0 and 1 run timer 0, channel 2 runs timer 1, channel 4 runs timer 2. So the buzzer tone never retunes a timer an RGB channel uses, and 2.7 (passive tone does not change the RGB flicker rate) holds whichever driver starts first. This mapping must be checked against core 3.x at implementation time. If core 3.x maps differently, only the channel constants change.

### Light driver interface and the `led_task` boundary (4.3, 1.8)

- **Two calls only: start, and show one `Frame`.** The strip driver wraps the code that is in `led_task.cpp` today (addLeds, the power limit, fill and show). The RGB driver wraps LEDC. `led_task` calls these and nothing else about the light.
- **The strip path is a move, not a rewrite.** The strip driver gets the existing lines unchanged, so strip behaviour is as before (1.8). A refactor-only diff is the check.
- **Each driver source is wrapped by its flag**, so exactly one is compiled in. Reason: no runtime switch means no dead strip code in the RGB image and no way to enable both lights.

### RGB driver (1.1 to 1.7)

- **PWM:** 8-bit, 5 kHz, on the three RGB channels above. 5 kHz is above visible flicker and camera banding at the 20 ms frame step. Duty follows `scale8(colour, intensity)`, the same product the strip uses, so `patternFor` and the cap apply unchanged and the host tests stay valid (1.1, 1.2). All three channels share one frequency and resolution, so sharing timer 0 between two of them is harmless.
- **Pins** are red 25, green 26, blue 27 in `hardware.h` (owner decision, brief).
- **Polarity and trim are pure helpers** in `lib/beacon_logic` (a new `rgb_output` unit): common anode inverts the duty, and each colour is scaled by its trim after the cap (1.4, 1.5). Reason: this is the only logic the RGB driver has, and as pure functions it is host-tested. With trims at 255 the output equals the strip's colour values, so the six states stay as distinct as on the strip (1.7). A discrete LED's green die is brighter, so a first look may need a lower green trim; the owner tunes it by eye and the defaults stay at identity.
- **Off is a constant pin level (1.4).** Common cathode off is duty 0, which is constant, so it never needs a detach. Common anode off is an inverted duty of 255 at 8 bits, which is a constant high only if core 3.x treats max duty as full on; otherwise one low count per period shows as a faint glow. Order: first verify, in the pinned core (espressif32 @ 8.0.0, Arduino core 3.x), that max duty gives a constant full-on level. If it does, use plain duty for both polarities. If not, detach the pin from LEDC and write the fixed high level only for common anode, and re-attach it when the colour is non-zero. Reason: at level 3 each channel toggles about 3 times per second, and a re-attach may reconfigure timer 0, which red and green share, so detach stays out of the path unless required.
- **Boot:** `start()` attaches the pins and shows Offline at once, as the strip driver does (1.6).
- **FastLED in the RGB build:** `esp32_rgb` overrides `lib_deps` to leave FastLED out, and `led_task.cpp` no longer includes it (the include moves into the strip driver). Reason: the library finder follows includes and `lib_deps`, so with neither present FastLED is not linked and no RMT use or `addLeds` can happen.

### Shared brightness cap (1.2)

The RGB build uses the shared `kBrightnessCap` of 64/255 and adds no new constant. Reason: `patternFor` applies the cap, so a second cap would need a second pattern function or a post-scale, which weakens the existing `beacon-firmware` cap property. At 3.3 V with 220 Ω each channel draws under 10 mA, so power does not force a different value. Trims only scale down, so they cannot exceed the cap. If the owner finds the LED too dim, a separate cap is a one-line constant plus the cap sweep reading the cap in use (Open questions).

### Buzzer decision function (2.2 to 2.5, 2.9, 2.10, 3.1)

A pure function in `lib/beacon_logic` (`buzzer_pattern`), no Arduino include. Its inputs are the display state and the State_Age that `led_task` already passes to `patternFor`; it returns on or off. The display state carries the silence rule: Offline and No_Signal are separate values, so the function needs no extra flag to stay silent in them (2.2).

- Levels 0 and 1, Offline and No_Signal are off for any age (2.2).
- Levels 2 and 3 use one rule: on when age < limit(level) and age % period(level) < on(level) (2.3, 2.4, 2.5, 2.9).
- Six `hardware.h` constants, owner-tunable by ear (Open questions). Defaults: level 2 on 100 ms, period 1 000 ms, limit 30 000 ms; level 3 on 100 ms, period 334 ms, limit 60 000 ms. The level 3 period is shorter, so the beep gets faster as the level rises (2.10).
- **Why each level has a limit:** the signal carries no ack and an ack leaves the level unchanged, so a beep with no end would keep going after a human has taken the incident. A limit stops it with no contract change (2.5, 2.9). The level 2 limit equals the tier 1 wait (30 s): by then the incident is acked or has moved to level 3. The level 3 limit (60 s) covers the tier 2 wait (30 s) with room to spare. If the tier waits change in infra, the owner retunes the two limits.
- **Each beep starts with a red flash:** `patternFor` starts each period with the on phase, the beep also starts at the start of its period, and both read the same State_Age. The light's level 2 and level 3 periods in `hardware.h` (1 000 ms and 334 ms) equal the beep periods, so the lock holds for the whole state. Retuning a beep period away from the light's period loses it.
- The sound of a given age is the same whatever happened before the state began ("fear is data").

### Buzzer driver (2.1, 2.7, 2.8, 4.1)

- **Interface:** start (pin to the off level), and set on or off. Each frame `led_task` passes the display state and State_Age it already has to the decision function, and calls set only when the answer changes. `main.cpp`, `led::setState` and the one-byte state are unchanged in every build (3.1). Set is called only on a change, so the pin is not rewritten every 20 ms and a passive tone is not restarted every frame.
- **Independence:** the driver depends on `hardware.h` only, not on the RGB or strip driver, so it builds and works in any flag combination (4.1).
- **Silent at boot (3.4):** the buzzer `start()` runs first in `led_task::start()`, before the light attaches its pins and before the task exists, so nothing can sound before the first display state is applied.
- **Polarity (2.8):** one compile-time flag inverts the pin level for an active module and the duty for a passive one. The decision function stays polarity-free, so both polarities sound and stay silent at the same times. The off level is written at start, so an active-low module does not sound while the pin floats after reset.
- **Active type:** GPIO 33 driven high for on, low for off (inverted with the active-low flag). Plain digital write, so off is always a fixed level.
- **Passive type (2.7):** LEDC at 2 700 Hz, 50 % duty for on, on channel 4 (timer 2, see above). Off for active-high is duty 0, which is constant. Off for active-low is duty 0 or max duty, whichever is verified constant. Order as for the RGB driver: first verify, in the pinned core (espressif32 @ 8.0.0, Arduino core 3.x), that max duty gives a constant full-on level; if verified, use plain duty. Only if not verified, an active-low buzzer detaches the pin from LEDC on off, writes the fixed high level, and re-attaches when the tone starts. Reason: a passive buzzer on a non-constant level is not fully silent (2.8, 2.2), and detach stays out of the path unless required.
- **Non-blocking (2.6):** no `tone()` with a duration and no `delay()`. The 20 ms step is fine for the 100 ms beep, with a worst-case error of one frame.

### Build-time settings (4.4)

All new values are constants in `hardware.h` (committed), in a block per feature, with no Arduino include so host code can read them: the three RGB pins, the common-anode flag, three trims, the buzzer pin, type, active-low flag, tone, the six buzzer timings (on time, period and limit for level 2 and for level 3), and the LEDC channel numbers for RGB and buzzer. Only the two selection flags are in `platformio.ini`, because they decide which sources compile. The constants stay valid in builds where they are unused. Pins 25/26/27 and 33 are output-capable, not strapping pins, not the strip's GPIO 5, and not used by Wi-Fi on `esp32dev`.

### Hardware checklist

`firmware/HARDWARE_CHECKLIST.md` gets the changes listed in the brief: the env in the result line, a step 0 for polarity and buzzer type, and buzzer checks added to the existing steps. The wording is a task, not a design decision.

## Data Models

No stored data, no contract change, no new message. The new compile-time constants are listed under Build-time settings. The display state and `Frame` types of `beacon-firmware` are reused unchanged. The only new runtime value, in buzzer builds only, is the buzzer's last on/off answer, owned by `led_task`.

## Correctness Properties

*A property is a characteristic or behaviour that should hold true across all valid executions of a system. These run on the host against `lib/beacon_logic` as deterministic sweeps with no clock and no randomness. Light and buzzer pin output is covered by the manual checklist.*

### Property 1: RGB duty cap and trim

- P1: For any colour, intensity and trim, the RGB duty never exceeds the cap times trim over 255, and a trim of 255 gives the strip's value unchanged (1.2, 1.5).

**Validates: Requirements 1.2, 1.5**

### Property 2: Common anode inversion

- P2: For any duty, the common-anode output is 255 minus the common-cathode output, and applying the inversion twice returns the duty (1.4).

**Validates: Requirements 1.4**

### Property 3: Silent states

- P3: For any display state among levels 0, 1, Offline and No_Signal and any State_Age, the buzzer is off (2.2, 3.4).

**Validates: Requirements 2.2, 3.4**

### Property 4: Level 2 period and limit

- P4: For any State_Age below the level 2 limit, the buzzer in level 2 is on exactly during the on-part of each level 2 period (100 ms of every 1 000 ms), and for any age at or above the limit (30 000 ms) it is off (2.3, 2.9).

**Validates: Requirements 2.3, 2.9**

### Property 5: Level 3 period and limit

- P5: For any State_Age below the level 3 limit, the buzzer in level 3 is on exactly during the on-part of each level 3 period (100 ms of every 334 ms), and for any age at or above the limit (60 000 ms) it is off (2.4, 2.5).

**Validates: Requirements 2.4, 2.5**

### Property 6: Decision determinism

- P6: For any display state and State_Age, two calls of the decision function return the same answer, whatever was called before (2.3, 2.4, 3.1).

**Validates: Requirements 2.3, 2.4, 3.1**

### Property 7: Level 3 period is shorter than level 2's

- P7: The configured level 3 beep period is shorter than the configured level 2 beep period (2.10).

**Validates: Requirements 2.10**

### Property 8: Pattern unchanged

- P8: For any display state and age, `patternFor` returns the same colour and intensity as before this change, so the flash-rate, cap and distinct-pattern sweeps of `beacon-firmware` still hold for the RGB build (1.1, 1.7).

**Validates: Requirements 1.1, 1.7**

### Coverage beyond host properties

| Requirement | Covered by |
| --- | --- |
| 1.6, 1.8, 4.2 | build check and checklist step 1 (Offline shows blue; default env unchanged) |
| 2.1, 4.1, 4.3, 4.4 | build check: each flag combination compiles, and the no-buzzer image has no buzzer symbols |
| 3.1, 3.2, 3.3 | P3 to P6 (the decision depends only on display state and State_Age) and checklist steps 4, 7 and 8 (buzzer builds): beeps again after a power cycle at level 2; silent while Offline; beeps again for up to the limit when Wi-Fi returns during level 3, expected per the known limitation |
| 3.4 | P3 and checklist step 1 (buzzer builds): silent at boot and while Offline before the first connection |
| 2.6 | checklist (light and Wi-Fi keep running while the buzzer sounds) and design: same task, no blocking calls |
| 2.7 | checklist step 0 (passive buzzer) and fixed channel mapping; no host property |
| 2.8 | checklist step 0 (active-low module is silent at boot) |
| 1.3 | checklist step 9 (animation never freezes during reconnect); design: same task, no blocking calls |
| 1.1 to 1.7 pin output | checklist steps 1 to 5 |

## Error Handling

- **No new runtime failure paths.** If a LEDC attach call reports failure, the driver logs one line with the pin number only and carries on, so a wrong pin shows on the serial log and not as a crash. Network handling and the animation keep running (2.6).
- **No flag combination is rejected.** Both flags are valid alone or together (4.1).
- **Wrong polarity or buzzer type** is a hardware fact the firmware cannot detect. Checklist step 0 covers it: inverted colours mean set common anode; a buzzer sounding at boot means active-low; a buzzer that only clicks is passive.
- **A beep outliving an ack** is handled by the per-level time limit, not by an error path.
- **Wi-Fi drop and return during level 2 or 3 (accepted limitation):** the Display_State passes through Offline, so State_Age restarts and the beeps run again for up to that level's limit, even after an ack. The owner accepts this; no incident tracking is added (3.2).

## Testing Strategy

- **Host (`pio test -e native`, Unity):** P1 to P8 as deterministic sweeps over states, ages and values, including edges: age 0, one below and at each period boundary, and one below and at the limit, for level 2 and level 3. Existing tests stay unchanged and must pass. Property libraries are not used with Unity, as in `beacon-firmware`.
- **Build:** `pio run -e esp32_example` and `pio run -e esp32_rgb_example` build with no new warnings. The RGB build is checked to contain no FastLED objects. A scratch build with the buzzer flag alone also compiles.
- **Strip unchanged:** the strip driver diff against the old `led_task.cpp` is reviewed as a move only (1.8).
- **Hardware, manual checklist:** polarity, buzzer type, six distinct states on one LED, and no glow from a common-anode LED while a colour is off. Buzzer builds only: silent at boot and while Offline before the first connection (step 1, 3.4); about 1 beep/s with the red flash at level 2, and an ack within 30 s leaves the beeps running until about 30 s (step 2); about 3 beeps/s at level 3, stopping after about 60 s while the light keeps flashing (step 3); beeps again after a power cycle at level 2 (step 4, 3.3); silent at level 0 (step 5); silent while Offline (step 7); beeps again for up to the limit when Wi-Fi returns during level 3 (step 8, 3.2, expected per the known limitation).
- Property-based testing does not apply to PWM and pin output; the manual checklist covers it.

## Open questions

1. Pins: are GPIO 25/26/27 (RGB) and 33 (buzzer) right for the owner's kit wiring? If one conflicts, name an output-safe replacement (not strapping, not 34 to 39).
2. Separate RGB cap: keep the shared 64/255 (this design), or add a separate RGB cap after a first look at the LED?
3. Buzzer timings: keep the defaults (level 2: 100 ms on every 1 000 ms, 30 s limit; level 3: 100 ms on every 334 ms, 60 s limit), or tune them after the first run?
