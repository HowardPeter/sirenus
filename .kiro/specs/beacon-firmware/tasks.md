# Implementation Plan: Beacon Firmware

## Overview

Core side first: the `lightLevel` field, the IoT port and configuration, then the body of `publishLight` behind the M3 seam, then the bundles. Firmware side next: the PlatformIO project, the pure `beacon_logic` modules with host tests, then the hardware shell. Core property tests live in `services/tests/engine/` with fakes in `services/tests/support/`. Firmware host tests live in `firmware/test/test_<module>/`. Section names refer to design.md. Tasks 3.2 and 8.2 need `contracts/device-signal/v0` merged by the owner first.

## Tasks

- [x] 0. Dependencies
  - [x] 0.1 Add `@aws-sdk/client-iot-data-plane` to `services/package.json`
    - Exact version, no range, same as `client-dynamodb` and `client-sfn`; esbuild already bundles the SDK, so no config change
    - _Requirements: 1.4_

- [x] 1. The `lightLevel` field
  - [x] 1.1 Write `lightLevel` with every `light_set` in `services/engine/timeline.ts`
    - Per "Current_State read": the `light_set` case adds a `set` of `lightLevel` to the counter update; other event types are unchanged
    - _Requirements: 1.2, 1.3_
  - [x] 1.2 Write `lightLevel` 0 in the close transaction in `services/engine/resolve.ts`
    - Per "Current_State read": next to `status` and `level`, in the same transaction
    - _Requirements: 1.2, 1.9_
  - [x] 1.3 Write property test for `lightLevel` tracking
    - **Property 2: `lightLevel` equals the last committed `light_set`; an ack leaves it unchanged**
    - File `services/tests/engine/light-level.property.test.ts`
    - **Validates: Requirements 1.3**
  - [x] 1.4 Extend the timeline and resolve example tests
    - `lightLevel` stored with `light_set` 2 and 3, 0 on close, absent before the first `light_set`, `level` keeps its M3 meaning
    - Files `services/tests/engine/timeline.test.ts`, `services/tests/engine/resolve.test.ts`
    - _Requirements: 1.2, 1.3_

- [x] 2. IoT port, configuration and fakes
  - [x] 2.1 Implement the IoT port in `services/engine/iot-port.ts`
    - Per "Module layout": narrow wrapper over the IoT Data Plane client, built on first use, `maxAttempts` 1, per-request timeout at most 1 s and never more than the time left
    - _Requirements: 1.4, 2.6, 2.9_
  - [x] 2.2 Add the IoT settings read to `services/engine/config.ts`
    - Per "Configuration": `IOT_DATA_ENDPOINT` and `SIGNAL_TOPIC` read at call time; a missing or empty value names the variable, never a value
    - _Requirements: 2.6, 2.7, 2.8_
  - [x] 2.3 Implement the publisher's own item reader in `services/engine/light-reader.ts`
    - Per "Failure handling": its own DynamoDB document client with `maxAttempts` 1, built on first use, and a consistent `GetItem` that takes an abort signal from the time left; `services/engine/store.ts` and its shared client are not changed
    - _Requirements: 1.1, 2.9_
  - [x] 2.4 Add fakes in `services/tests/support/`
    - `fake-iot.ts` with a retained slot, publish log, injectable failure and delay; reuse the in-memory table model and `fake-clock.ts`
    - _Requirements: 1.4, 1.9, 2.1_

- [x] 3. The `publishLight` body
  - [x] 3.1 Implement the Current_State read in `services/engine/light-publish.ts`
    - Per "Current_State read": one consistent `GetItem` through the reader of 2.3 (not `TableStore`), with an abort signal from the time left, closed gives 0, open gives `lightLevel`, `seq` from `seqCounter`, missing item and open item without `lightLevel` give a skip result
    - _Requirements: 1.1, 1.2, 1.6, 1.7, 2.2_
  - [x] 3.2 Implement the publish loop in `services/engine/light-publish.ts`
    - Per "Read-after-publish loop" and "Failure handling": message built from `DeviceSignalV0`, schema check before every publish, QoS 1 retained, re-read and compare, bound of 3 publishes, one retry, one 2 s deadline, one log line per failure or skip; `msg` values from "Log `msg` catalogue"
    - _Requirements: 1.4, 1.5, 1.8, 1.9, 2.1, 2.3, 2.4, 2.7, 2.9, 2.10_
  - [x] 3.3 Replace the `publishLight` body in `services/engine/light-effect.ts`
    - Delegates to `light-publish.ts`; `applyLightEffect`, its catch-all and `light_set_stub` stay as they are. Replaces the body of `escalation-engine` task 1.6; its M3 tests (`services/tests/engine/light-effect.test.ts`, `services/tests/notify-light/`) must still pass
    - _Requirements: 2.3, 2.5, 2.8_
  - [x] 3.4 Write property test for published state
    - **Property 1: Published level and `seq` equal the table state, never the requested level**
    - File `services/tests/engine/light-publish.state.property.test.ts`
    - **Validates: Requirements 1.1, 1.2**
  - [x] 3.5 Write property test for convergence
    - **Property 3: The retained message has the incident id and the Current_State level for any interleaving, including a late level 3 after a close**
    - File `services/tests/engine/light-publish.converge.property.test.ts`
    - **Validates: Requirements 1.8, 1.9**
  - [x] 3.6 Write property test for bounded valid publishes
    - **Property 4: At most 3 publishes per call, each QoS 1, retained and valid against the device-signal schema**
    - File `services/tests/engine/light-publish.bounded.property.test.ts`
    - **Validates: Requirements 1.4, 1.5, 1.8**
  - [x] 3.7 Write property test for failures
    - **Property 5: Failures, skips and the deadline return normally with one log line and an unchanged table; one retry only while time is left**
    - File `services/tests/engine/light-publish.failure.property.test.ts`
    - **Validates: Requirements 1.5, 1.6, 1.7, 2.1, 2.2, 2.3, 2.7, 2.9, 2.10**
  - [x] 3.8 Write property test for the success log
    - **Property 6: One `light_published` line per publish with id, level and `seq`; no payload, endpoint or topic logged**
    - File `services/tests/engine/light-publish.log.property.test.ts`
    - **Validates: Requirements 2.4**
  - [x] 3.9 Write example tests for the publisher (after 3.3)
    - Late level 3 after close ends at 0, close publish retried once, deadline at 2 s, read failure on the re-read keeps the earlier publish, missing variable names only the variable, `light_set_stub` still logged, a core with no device registered opens, escalates and closes
    - File `services/tests/engine/light-publish.test.ts`
    - _Requirements: 1.6, 1.7, 1.9, 2.1, 2.2, 2.5, 2.7, 2.8, 2.9, 2.10_

- [x] 4. Checkpoint - Ensure all tests pass
  - Run `npm test` and `npm run typecheck` in `services/`. The M3 light effect, notify-light, resolve and branch tests must still pass. Ask the user if questions arise.

- [x] 5. Bundles
  - [x] 5.1 Update `services/tests/build.test.ts` for the changed bundles
    - Expect `notify-light.mjs` and `ingest.mjs` in `services/dist/` to export `handler` and to load with no AWS or IoT environment set
    - _Requirements: 2.6, 2.8_
  - [x] 5.2 Rebuild the bundles with `npm run build` in `services/`
    - Updated `services/dist/notify-light.mjs` and `services/dist/ingest.mjs` include the publisher
    - _Requirements: 1.4_

- [x] 6. Checkpoint - Ensure build, tests and type check pass
  - Run `npm run build`, `npm test` and `npm run typecheck` in `services/`. Ask the user if questions arise.

- [x] 7. Firmware project
  - [x] 7.1 Create `firmware/platformio.ini` with `native`, `esp32` and `esp32_example` environments
    - Per "Firmware modules": `board = esp32dev` (ESP32 DevKit V1); libraries `arduino-mqtt`, `ArduinoJson`, `FastLED` with pinned versions; `native` env builds `lib/beacon_logic` with Unity and no Arduino includes, and also lists `ArduinoJson` in `lib_deps` because `beacon_logic` builds on the host; `esp32` includes `secrets.h`, `esp32_example` sets a build flag that makes the shell include `secrets.example.h` instead, so no copy of the owner's `secrets.h` is ever made or removed
    - _Requirements: 4.7, 6.1_
  - [x] 7.2 Create `firmware/include/hardware.h`
    - Per "Hardware constants": LED pin, LED count, brightness cap, frame interval, MQTT buffer 512, keep-alive 30 s, reconnect schedule, pattern timings; set the owner decisions of "Hardware constants": GPIO 5, 16 LEDs, brightness cap 64/255, FastLED power limit 5 V / 300 mA (real values, not placeholders)
    - _Requirements: 3.3, 3.4, 3.5, 5.9, 6.3_
  - [x] 7.3 Create `firmware/include/secrets.example.h`
    - Placeholders only, the seven macros of "Secrets header"
    - _Requirements: 6.1, 6.2_
  - [x] 7.4 Create `firmware/.gitignore`
    - Ignores `include/secrets.h` and `.pio/`
    - _Requirements: 6.1_

- [x] 8. `beacon_logic` in `firmware/lib/beacon_logic/`
  - [x] 8.1 Implement the message parser in `message.h` and `message.cpp`
    - Per "Parser": every field with type and range, `schemaVersion` `"0"`, no unknown fields, `at` presence only
    - _Requirements: 4.5_
  - [x] 8.2 Write host tests for the parser
    - **Property 8: Invalid, unknown-version and unknown-field messages are rejected**
    - Sweep the valid and invalid examples of `contracts/device-signal/v0/examples/`, read at run time from `../contracts/device-signal/v0/examples/` relative to `firmware/`; reason: no build step and the test always sees the contract's current examples
    - File `firmware/test/test_message/test_main.cpp`
    - **Validates: Requirements 4.5**
  - [x] 8.3 Implement the seq rule in `seq_rule.h` and `seq_rule.cpp`
    - Per "Seq rule and state machine": one pure function over the last applied incident id and `seq`
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.6_
  - [x] 8.4 Write host tests for the seq rule
    - **Property 7: Applied exactly when the incident differs or `seq` is equal or higher; the empty payload resets**
    - **Property 8: Invalid input leaves the last applied incident id and `seq` unchanged**
    - File `firmware/test/test_seq_rule/test_main.cpp`
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5, 4.6**
  - [x] 8.5 Implement the display state function in `display_state.h` and `display_state.cpp`
    - Per "Seq rule and state machine": link, applied or not, last applied level
    - _Requirements: 4.6, 5.3, 5.4, 5.5, 5.6, 5.7_
  - [x] 8.6 Write host tests for the display state
    - **Property 10: Offline when the link is down, No_Signal when up with nothing applied, else the last applied level**
    - File `firmware/test/test_display_state/test_main.cpp`
    - **Validates: Requirements 4.6, 5.3, 5.4, 5.5, 5.6, 5.7**
  - [x] 8.7 Implement the pattern function in `pattern.h` and `pattern.cpp`
    - Per "Patterns": (display state, ms since state began) to colour and intensity, integer triangle wave, brightness cap 64/255 applied inside; Offline blue 2 s on / 2 s off, No_Signal dim white with a 100 ms blink every 3 s
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.7, 5.10_
  - [x] 8.8 Write host tests for flash rate and brightness cap
    - **Property 9: At most 3 rising edges in any one-second window; intensity never above the cap**
    - File `firmware/test/test_pattern_rate/test_main.cpp`
    - **Validates: Requirements 3.3, 3.4, 3.5**
  - [x] 8.9 Write host tests for distinct patterns
    - **Property 11: Every pair of Offline, No_Signal and levels 0 to 3 differs in colour and pattern; No_Signal (dim white, 100 ms blink every 3 s) differs from level 0 in both**
    - Level 0 steady green, level 1 breathe and restart on state change (3.1, 3.2, 3.7)
    - File `firmware/test/test_pattern_distinct/test_main.cpp`
    - **Validates: Requirements 3.1, 3.2, 3.7, 5.10**
  - [x] 8.10 Implement the backoff schedule in `backoff.h` and `backoff.cpp`
    - Per "Reconnect schedule": fixed delays, index reset on success, no jitter
    - _Requirements: 5.9_
  - [x] 8.11 Write host tests for the backoff
    - **Property 12: Delays come from the fixed schedule, never decrease, reset after a connect**
    - File `firmware/test/test_backoff/test_main.cpp`
    - **Validates: Requirements 5.9**

- [x] 9. Hardware shell in `firmware/src/`
  - [x] 9.1 Implement the LED task in `led_task.cpp`
    - Per "Non-blocking animation": FreeRTOS task pinned to `ARDUINO_RUNNING_CORE` with priority 2 (loop task is 1), 20 ms frames, FastLED power limit applied at setup, `millis()` clock, reads one atomic display-state byte, makes no network calls
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7_
  - [x] 9.2 Implement Wi-Fi, TLS and MQTT in `net.cpp`
    - Per "Libraries", "Boot" and "Secrets header": the header name comes from the per-environment build flag of 7.1; mTLS with the thing's own certificate, thing name as client id, subscribe at QoS 1 to the Signal_Topic only, no publish, connect timeouts of a few seconds, backoff from `beacon_logic`, serial log of state names, levels and `seq` only
    - _Requirements: 4.7, 4.8, 5.1, 5.2, 5.3, 5.5, 5.6, 5.8, 5.9, 6.1, 6.4_
  - [x] 9.3 Wire the shell in `main.cpp`
    - Boot shows Offline; messages go through parser, seq rule and display state; the retained message after connect restores the level
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 5.3, 5.4, 5.7, 5.8_
  - [x] 9.4 Check the firmware builds with the example header
    - `pio run -e esp32_example`; `include/secrets.h` is never read, copied, overwritten or deleted
    - _Requirements: 6.1, 6.2_
  - [x] 9.5 Add the serial-secrets check in `firmware/scripts/check-serial-secrets.mjs`
    - Fails if any `Serial` print in `firmware/src/` references a secrets macro (`WIFI_SSID`, `WIFI_PASSWORD`, `IOT_ENDPOINT`, `THING_NAME`, `DEVICE_CERT_PEM`, `DEVICE_KEY_PEM`, `ROOT_CA_PEM`); run it with `node` from `firmware/`
    - _Requirements: 6.4_

- [x] 10. Checkpoint - Ensure all tests pass
  - Run `pio test -e native`, `pio run -e esp32_example` and `node scripts/check-serial-secrets.mjs` in `firmware/`, and `npm test` in `services/`. Ask the user if questions arise.

- [x] 11. Hardware checklist
  - [x] 11.1 Write the manual checklist in `firmware/HARDWARE_CHECKLIST.md`
    - Per "Testing Strategy": red within 60 s of the alarm, fast red at level 3, green on close, power cycle at levels 2 and 0, Wi-Fi off shows Offline then recovers, no LED freeze during reconnect; result lines for the handbook experiment log; the owner runs it
    - _Requirements: 3.6, 5.5, 5.6, 5.8_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["0.1", "1.1", "1.2", "2.2", "2.3", "7.1", "7.2", "7.3", "7.4", "8.1", "8.3", "8.5", "8.7", "8.10"] },
    { "id": 1, "tasks": ["1.3", "1.4", "2.1", "2.4", "3.1", "8.2", "8.4", "8.6", "8.8", "8.9", "8.11", "9.1"] },
    { "id": 2, "tasks": ["3.2", "9.2"] },
    { "id": 3, "tasks": ["3.3", "3.4", "3.5", "3.6", "3.7", "3.8", "9.3", "9.5"] },
    { "id": 4, "tasks": ["3.9", "5.1", "9.4"] },
    { "id": 5, "tasks": ["5.2", "11.1"] }
  ]
}
```
