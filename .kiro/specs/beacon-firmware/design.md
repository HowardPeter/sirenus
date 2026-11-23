# Design Document

## Overview

M6 Beacon has two parts. In `services/`, the body of `publishLight` (the M3 seam in `services/engine/light-effect.ts`) publishes the Current_State of an Incident to the Signal_Topic. In `firmware/`, an ESP32 program shows that state on a WS2812 strip. Topic, fields, levels and device rules come only from [`contracts/device-signal`](../../../contracts/device-signal/README.md) and are not restated. Requirement IDs refer to `requirements.md` in this folder. Brief: `docs/briefs/m6-beacon.md`.

Decisions that shape everything else:

- **Publish what the table says, not what the caller asked for.** Callers can be late and out of order, so the call's level is ignored (1.2).
- **One new field on the Incident item makes that read a single `GetItem`.** No query and no new IAM action (see Components).
- **The Core never learns which devices exist.** A retained message on a shared topic replaces the device shadow. `escalation-engine` is not edited; the changes to it are listed in `requirements.md` and in Data Models below.
- **The firmware keeps all decisions in a pure C++ module** with no Arduino includes, so the host test run covers them. The hardware layer is a thin shell around it.

## Architecture

```mermaid
flowchart LR
  NL[notify-light<br/>light_set 2 or 3] --> AL[applyLightEffect]
  RS[resolve in ingest<br/>light_set 0 + closed] --> AL
  AL --> PL[publishLight]
  PL -->|consistent GetItem| T[(DynamoDB)]
  PL -->|publish, QoS 1, retain| IOT[IoT Core<br/>Signal_Topic]
  IOT -->|retained on subscribe| BC[Beacon firmware]
  IOT --> OTHER[any other device]
```

Both callers commit the timeline write first and call the effect after it (M3 rule, unchanged). `applyLightEffect` keeps its catch-all, so even a bug in the new body cannot fail the step or the resolve (2.1).

Alternatives rejected:

- **A DynamoDB stream feeding one publisher** would serialise publishes and remove the race, but needs a new Lambda, a stream and more IAM. The read-after-publish loop gives the same final state with no new infra.
- **Publishing the requested level** leaves the retained state red after a close when a late level 3 arrives after the close. This is the race the brief describes.
- **Device shadow** ties the Core to a thing name. Rejected by the owner.

## Components and Interfaces

### Current_State read (1.1 to 1.3, 1.6, 1.7)

- **One consistent `GetItem` of the Incident item.** The table port already does strongly consistent reads (`store.ts`). The engine Lambdas hold no `dynamodb:Query`, so the state cannot come from a timeline query. Finding "the latest `light_set`" would need one.
- **New Incident field `lightLevel`** (0 to 3). It is set in the same transaction as every `light_set` event: in `writeTimelineEvent` when the body type is `light_set` (it updates the counter with `add: { seqCounter: 1 }`; the `light_set` case adds a `set` of `lightLevel` to that same update, as resolve already combines `add` and `set`), and in the resolve close transaction next to `status` and `level`. Reason: the field and the event can never disagree, and no extra write or condition is needed. The existing `level` field keeps its M3 meaning (set at open and at close only) and is not reused, because it stays 2 after `light_set` 3.
- **State rule.** Closed gives level 0. Open gives `lightLevel`. The incident id comes from the item key, and `seq` is the item's `seqCounter` at the time of the read. A closed item's `lightLevel` is also 0, so the status check is a second guard, not the only one.
- **Ack leaves the state alone** (1.3). The Light_Publisher is not called on ack. An `acked` event bumps `seqCounter` but not `lightLevel`, so the Current_State level is unchanged and a later publish carries a higher `seq`. Devices accept an equal or higher `seq`, so this is safe and needs no special case.
- **Level 1 is never published.** M3 never writes `light_set` 1. The firmware still implements the level 1 pattern, because the contract defines it.
- **Open with no `lightLevel`** (1.7): this happens only if the effect is called before any `light_set` committed, or for a dev incident created before this change. Publish nothing and log one skip line. Publishing level 2 as a guess would put a light state on the topic that the timeline never recorded, which breaks "fear is data".
- **Missing item** (1.6): publish nothing, log one skip line. The callers only run after a commit, so this means the item was removed; nothing sensible can be shown.

### Read-after-publish loop (1.8, 1.9)

The race: notify-light commits `light_set` 3 and reads state 3. Resolve commits the close and publishes 0. Then notify-light publishes its stale 3, and the retained message is red after the close.

- **Mechanism.** After each publish the publisher reads the item again and compares the new Current_State with what it just published (level and `seq`). If they differ it publishes the new state and reads again. Reason: a publisher that finishes with "I read the same state I published" cannot have left a stale retained message, because state only moves forward (`seqCounter` never decreases, and closed is terminal).
- **Why the final message is right.** Take the last publish in wall-clock order. Its publisher read state X before publishing, then re-reads Y after. State is monotonic, so Y is at least as new as X. If Y differs, the publisher publishes Y. If Y equals X, X was current when the last write landed. Any later change of level or status comes from a `light_set` or close, each of which is followed by its own publisher call with the same loop. So the retained message always has the incident id and the Current_State level (1.9).
- **Bound of 3 publishes per call.** Reason: in this system the state changes a handful of times per incident, and a call that keeps seeing change is rare enough to cap. A loop with no cap could run until the Lambda timeout if a writer kept bumping `seqCounter`. When the bound is hit the last publish stands and a skip line says so.
- **`seq` can trail.** `acked` and `call_requested` raise `seqCounter` without calling the Light_Publisher, so the retained `seq` may be lower than the item's, and 1.9 therefore covers the id and level only. The loop still compares `seq` too, so a `seq`-only change during a call costs at most one extra publish.
- **Retries are safe.** A Step Functions retry of notify-light calls the effect again. The publish carries state, not an action, so repeating it is harmless.

### Failure handling (2.1 to 2.3, 2.7, 2.9, 2.10)

- Every failure path (read, publish, missing config, schema mismatch) writes exactly one log line and returns normally. The body never writes to the table, so the timeline and the Incident item are untouched.
- **Failure on the re-read:** one read-failure line; the earlier publish stands. **Failure on a later publish:** one publish-failure line after the retry below.
- **Retry once (2.10).** If a publish fails and time is left before the deadline, the publisher retries that publish once; the retry counts in the bound of 3 publishes (1.8). Reason: resolve is the last Light_Publisher call of an Incident, so a failed or timed-out close publish leaves the retained message red after the close until the next Incident (golden path step 7). One retry covers a transient failure without a second deadline.
- **Remaining risk.** If the retry also fails or the deadline passes, the retained state can stay wrong after the close; nothing corrects it before the next Incident. The same gap exists on an open Incident: if the level 2 publish is lost (deadline, or failed twice), the retained message keeps the previous Incident's level 0 (green) while the Incident is red, until `light_set` 3 or the close publishes again. This is the "never a false green" case of the brief (`docs/briefs/m6-beacon.md`, Firmware, the Offline reason). The same infra alarm (`docs/briefs/m6-beacon-infra.md` section 7: `light_publish_failed`, `deadline`) makes it visible. No mechanism is added.
- **Alarmed by infra.** The failure and skip log lines are alarmed in `docs/briefs/m6-beacon-infra.md`, section 7, so this risk is visible to the owner.
- **Schema check before every publish** (1.5): the message is validated against `contracts/device-signal/v0/schema.json` with the same ajv 2020 setup as `services/shared/validator.ts`, using the generated `DeviceSignalV0` type. A failing message is a bug in the Core, so it is skipped and logged, not sent. It cannot happen when the state rule holds; the check guards the contract boundary.
- **One deadline of about 2 s for the whole call** (2.9), covering every read and publish in the loop. Each request gets a timeout of at most 1 s and never more than the time left, so no request outlasts the deadline. The IoT client and the publisher's `GetItem` run with `maxAttempts` 1, because the SDK default (3 attempts with backoff) could use the whole deadline on one request; the only retry is the publisher's own. The publisher has its own DynamoDB document client for this, and its `GetItem` takes an abort signal from the time left. The shared `TableStore` and its client stay unchanged, because they serve every M3 transaction and a changed retry setting would alter M3 behaviour. Reason: resolve runs inside ingest, which the CloudWatch adapter calls with a 5 s per-attempt timeout (`infra/core/locals.tf`). A slow IoT call that pushed ingest past 5 s would make the adapter treat the resolve as failed and retry, which breaks "a publish failure never fails the resolve". When the deadline passes, the call logs one `light_publish_skipped` line with reason `deadline` and returns.
- The existing `engine_step_failed` catch in `applyLightEffect` stays as the backstop for anything unexpected.

### Module layout in `services/engine/`

`light-effect.ts` keeps `applyLightEffect` and the `publishLight` seam; its body delegates. A new module holds the state read and the loop, a second holds the narrow IoT port (a wrapper over the IoT Data Plane client, as `ExecutionStarter` wraps Step Functions). Real clients are built on first use from the environment, so importing the module needs no AWS configuration and tests inject fakes. `engine/` imports nothing from `demo-harness/`.

### Configuration

| Variable | Used by | Meaning |
| --- | --- | --- |
| `IOT_DATA_ENDPOINT` | `publishLight` in notify-light and ingest | Host name of the account's IoT data endpoint. |
| `SIGNAL_TOPIC` | same | Topic name to publish to. The contract owns the value. |
| `TABLE_NAME` | same (already set) | Table to read the Incident item from. |

Missing or empty `IOT_DATA_ENDPOINT` or `SIGNAL_TOPIC` gives one failure line naming the variable, never a value (2.7). Both are read at call time, so a core without devices still deploys (2.8).

IAM and wiring are in `docs/briefs/m6-beacon-infra.md`. The code needs one thing beyond M3: permission to publish and to publish retained on the Signal_Topic, for notify-light and ingest. It needs no new DynamoDB action, because it only calls `GetItem`.

### Log `msg` catalogue

All existing values stay, including `light_set_stub` (the golden-path script counts it). New values carry `incidentId` and never use the key `level`; the level key is `lightLevel`. No payload, endpoint or topic is logged.

| `msg` | Level | Meaning |
| --- | --- | --- |
| `light_published` | info | A publish succeeded. Carries `lightLevel`, `seq` (2.4). |
| `light_publish_failed` | error | The publish call failed. Carries `lightLevel` (2.1). |
| `light_read_failed` | error | The Incident read failed (2.2). |
| `light_publish_skipped` | warn | Nothing published. Carries `reason`: `incident_not_found`, `no_light_level`, `invalid_message`, `bound_reached`, `deadline` (1.5 to 1.7, 1.8, 2.9). |
| `light_config_missing` | error | Names the missing variable (2.7). |

### Firmware modules (`firmware/`)

- **`lib/beacon_logic/`**: pure C++, no Arduino includes. It holds the message parser, the seq rule, the display state machine, the pattern function and the backoff schedule.
- **`src/`**: Wi-Fi, TLS, MQTT, the LED task and the serial log. No decision lives here.
- **`include/`**: `secrets.example.h` (committed), `secrets.h` (git-ignored), `hardware.h` (committed constants).
- **`test/`**: host tests, run with `pio test -e native`.

**Libraries** (versions pinned in `platformio.ini`):

- `WiFiClientSecure` for mTLS. `arduino-mqtt` (256dpi) for MQTT: unlike PubSubClient it can subscribe at QoS 1, so a live message is not lost on a flaky link, and its buffer size is a constructor argument. The retained message covers anything missed while offline.
- `ArduinoJson` for parsing, used by `beacon_logic` too since it builds on the host. `FastLED` for WS2812, which drives the strip through the RMT peripheral, so `show` does not stall the Wi-Fi tasks.

**MQTT buffer: 512 bytes.** The largest valid message is under 256 bytes (contract). The extra room covers the topic and packet header. A message too large for the buffer is dropped by the library and the old state stays, which matches the rule for unreadable messages (4.5).

**Parser.** It requires every field with the right type and range, `schemaVersion` equal to `"0"`, and no unknown fields. Reason: the envelope is strict, so a v1 message with a new field must be ignored, not half-read. The `at` field is checked only for presence, string type and the trailing `Z`, because devices order by `seq` and never read time. The exact checks live in the code and are pinned by the contract's invalid examples (4.5).

**Seq rule and state machine.** The rule from requirements 4.1 to 4.6 is one pure function over the last applied incident id and `seq`. The display state is one function of three facts: link up or down, whether a message has been applied, and the last applied level. Link down always gives Offline, whatever was applied before (5.3, 5.5). Link up with nothing applied gives No_Signal (5.4). Link up with an applied level shows it, including right after a reconnect before the retained message arrives (5.7). An empty payload clears the applied state (4.6). The applied state is kept across a reconnect, so the retained message, which repeats the same `seq`, is applied again as "equal or higher" (4.3, 5.6).

**Patterns.** A pure function maps (display state, milliseconds since that state began) to a colour and an intensity. Restarting the clock on every state change drops the previous pattern (3.7). Intensity is scaled by the brightness cap inside this function, so the cap is tested on the host (3.5). The breathe uses an integer triangle wave rather than a sine, which keeps host and device output identical.

- Level 0 steady green. Level 1 yellow, 4 s breathe. Level 2 red, 500 ms on and 500 ms off (1 flash per second). Level 3 red with a 334 ms period (about 2.99 flashes per second), so the cap of 3 holds with margin (3.1 to 3.4).
- **Offline:** blue, 2 s on and 2 s off. **No_Signal:** dim white with a 100 ms blink every 3 s (owner decision, 20/11). Reason: steady dim white has the same steady pattern as level 0 green and can read as "all is well" at low brightness; the blink makes No_Signal differ from level 0 in colour and in pattern. Offline and No_Signal differ from the four levels and from each other in colour and in pattern (5.10). A dead link never looks green. A test checks every pair.

**Reconnect schedule (5.9).** A fixed list of delays: 1 s, 2 s, 5 s, 10 s, then 10 s for every later attempt. The index resets after a successful connect. No jitter, so behaviour is repeatable; one device on one topic has no thundering-herd problem to solve. Wi-Fi and MQTT attempts share the schedule.

**Non-blocking animation and the TLS handshake (3.6).** The mbedTLS handshake and the MQTT connect block the calling task for 1 to 3 s, and RSA work does not yield. An animation driven from `loop()` would freeze, and a frozen red LED looks like a fault. So the LED animation runs in its own FreeRTOS task pinned to `ARDUINO_RUNNING_CORE` with priority 2, above the Arduino loop task at 1 (owner decision, 20/11), one frame every 20 ms, reading time from `millis()`. The network code writes the display state into a single atomic byte; the LED task only reads it. One writer, one reader and one word of shared state mean no lock. Reason for a task over cooperative slicing: the library calls cannot be split into smaller non-blocking steps. This works on single- and dual-core chips, and a different board only changes `board` in `platformio.ini`. On a single-core chip the higher priority task still preempts the handshake at each tick. Connect and socket timeouts are set to a few seconds so a dead network cannot hold the loop task indefinitely.

**Boot.** The strip shows Offline from power-on until the first connect (5.3). After connecting and subscribing, IoT Core delivers the retained message, which is how the device is correct after a power cycle (5.8). The Beacon never publishes, subscribes only to the Signal_Topic and uses the thing name as client id (4.7, 4.8, 5.1, 5.2).

**Hardware constants** (`hardware.h`, compile time): LED data pin, LED count, brightness cap, frame interval, MQTT buffer size, MQTT keep-alive (30 s), reconnect schedule, and the pattern timings above (6.3). Owner decisions (20/11): board `esp32dev` (ESP32 DevKit V1), LED data pin GPIO 5, 16 LEDs (WS2812B ring), brightness cap 64/255, and a FastLED power limit of 5 V / 300 mA so a longer strip on USB still stays inside the port budget. Reason: 16 red LEDs at full draw about 320 mA; at the cap about 80 mA; plus ESP32 Wi-Fi peaks of about 250 mA, within the 500 mA USB budget. The power limit is a runtime guard and is not host-tested. The keep-alive of 30 s sets how fast a half-open link shows Offline: the broker closes a silent client after 1.5 times the keep-alive, and the device notices a missed ping response within about the same time, so Offline shows within about 45 s (5.5). A shorter value detects faster but adds traffic and wake-ups.

**Secrets header.** Macros read by the firmware and rendered from SSM by Claude Code's script (6.1, 6.2):

| Macro | Content |
| --- | --- |
| `WIFI_SSID`, `WIFI_PASSWORD` | Wi-Fi credentials |
| `IOT_ENDPOINT` | IoT data endpoint host |
| `THING_NAME` | thing name, also the MQTT client id |
| `DEVICE_CERT_PEM`, `DEVICE_KEY_PEM` | device certificate and private key |
| `ROOT_CA_PEM` | Amazon Root CA 1 |

`secrets.example.h` holds placeholders only. The serial log prints state names, levels and `seq` and never any macro value or the raw payload (6.4).

## Data Models

**Incident item (M3 table, one new attribute).** `lightLevel`, a number 0 to 3. Written by the timeline writer with every `light_set` event and by the resolve transaction (value 0). Absent on an incident that has had no `light_set`. No new item types, keys or indexes. Timeline events are unchanged, including the `light_set` shape, and stay append-only.

**Superseded M3 items** are listed in `requirements.md`, "Superseded and amended items". This design adds: the Configuration table above supersedes the M3 statement that no IoT value is needed, and the log catalogue above extends the M3 catalogue. Task 1.6 keeps its callers and its M3 tests.

**Signal message.** Built only from the generated `DeviceSignalV0` type. `incidentId` and `seq` come from the item read, `level` from the state rule, `at` from the clock at publish time.

## Correctness Properties

*A property is a behaviour that holds for all valid executions. Properties 1 to 6 run against the engine with the in-memory table model and a fake broker with a retained slot. Properties 7 to 12 run on the host against `beacon_logic`, with fixed seeds and no clock or randomness.*

### Property 1: Published state is the table state

- P1: For any Incident item state and any requested level, the published level and `seq` equal the Current_State read from the item, never the requested level (1.1, 1.2).

**Validates: Requirements 1.1, 1.2**

### Property 2: lightLevel tracks light_set

- P2: For any sequence of `light_set` writes, acks and a close, the item's `lightLevel` equals the level of the last committed `light_set`, and an ack leaves the Current_State level unchanged (1.3).

**Validates: Requirements 1.3**

### Property 3: Retained message converges

- P3: For any interleaving of publisher calls and state changes that ends quiet, the retained message has the Incident's id and the Current_State level, including a late level 3 after a close, whatever acks raised `seq` meanwhile (1.8, 1.9).

**Validates: Requirements 1.8, 1.9**

### Property 4: Bounded, valid publishes

- P4: For any call, the number of publishes is at most 3, and each one is QoS 1, retained and valid against the device-signal schema (1.4, 1.5, 1.8).

**Validates: Requirements 1.4, 1.5, 1.8**

### Property 5: Failures never escape

- P5: For any failure in the read, the publish or the configuration, and any missing item or open item without `lightLevel`, the call returns normally, writes exactly one failure or skip line, and leaves the table unchanged; a failed publish is retried once only while time is left, and a call that passes its 2 s deadline stops and logs one `deadline` line (1.5 to 1.7, 2.1 to 2.3, 2.7, 2.9, 2.10).

**Validates: Requirements 1.5, 1.6, 1.7, 2.1, 2.2, 2.3, 2.7, 2.9, 2.10**

### Property 6: One success log per publish

- P6: For any successful publish, exactly one `light_published` line is written with the incident id, the level and `seq`, and no payload, endpoint or topic is logged (2.4).

**Validates: Requirements 2.4**

### Property 7: Seq rule

- P7: For any sequence of valid messages, the Beacon applies a message exactly when the incident id differs from the last applied one or `seq` is equal or higher, and the empty payload resets that memory (4.1 to 4.4, 4.6).

**Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.6**

### Property 8: Invalid messages change nothing

- P8: For any invalid message, unknown `schemaVersion`, or message with an unknown field, the display state and the last applied incident id and `seq` are unchanged (4.5).

**Validates: Requirements 4.5**

### Property 9: Flash rate and brightness cap

- P9: For any display state and any one-second window, the pattern has at most 3 rising edges, and intensity never exceeds the brightness cap of 64/255; the FastLED power limit is a runtime guard and is not tested (3.3 to 3.5).

**Validates: Requirements 3.3, 3.4, 3.5**

### Property 10: Display state function

- P10: For any history of link and message events, the display state is Offline when the link is down, No_Signal when the link is up with nothing applied, and the last applied level otherwise (4.6, 5.3 to 5.7).

**Validates: Requirements 4.6, 5.3, 5.4, 5.5, 5.6, 5.7**

### Property 11: Distinct patterns

- P11: For any two distinct display states among Offline, No_Signal and the four levels, the colour and pattern pair differs (5.10).

**Validates: Requirements 5.10**

### Property 12: Fixed backoff

- P12: For any number of consecutive failed attempts, the delay comes from the fixed schedule, never decreases, and resets after a successful connect (5.9).

**Validates: Requirements 5.9**

## Error Handling

- **Core side:** failures are logged and swallowed as described under Failure handling. The timeline stays the record; the light is an effect.
- **Firmware, bad input:** an invalid, oversized or unknown-version message is ignored and the current state stays (4.5).
- **Firmware, link loss:** Offline shows at once and the schedule retries. On reconnect the device re-subscribes and the retained message restores the state (5.5, 5.6).
- **Firmware, a blocked network call:** the LED task makes no network calls, so a stuck connect cannot freeze the animation. The hardware watchdog stays at the platform default.
- **Missing secrets header:** the build fails at compile time, by design. The example header builds.

## Testing Strategy

- **Core, unit and property (Vitest, fast-check, at least 100 runs each, tagged `Feature: beacon-firmware, Property N`):** P1 to P6 on the in-memory table model with a fake IoT port. Existing M3 tests for `light-effect`, notify-light and resolve keep passing; new cases cover the `lightLevel` write.
- **Contract:** published messages are validated against `contracts/device-signal/v0/schema.json` in the same tests.
- **Firmware logic (PlatformIO `native`, Unity):** P7 to P12 as deterministic sweeps, plus the contract's valid and invalid examples through the parser.
- **Build:** `pio run` with `secrets.example.h` (the example header must compile).
- **Hardware, manual checklist:** red within 60 s of the alarm, fast red at level 3, green on close, power-cycle at levels 2 and 0, Wi-Fi off shows Offline then recovers, LED does not freeze during reconnect (3.6, 5.8).
- **Golden path:** steps 2, 3, 4 and 7 through the second device; a core with no device still passes (2.8).
- PBT does not apply to the TLS, Wi-Fi and LED hardware layer; the manual checklist covers it.
