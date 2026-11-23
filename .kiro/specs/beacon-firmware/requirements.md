# Requirements Document

## Introduction

M6 Beacon makes the light real. The Core publishes the current light state of the Incident to one shared retained MQTT topic, following [`contracts/device-signal`](../../../contracts/device-signal/README.md) (schema: `contracts/device-signal/v0/schema.json`). The Core does not know which devices exist. The ESP32 Beacon is the first device that follows the contract. Brief: `docs/briefs/m6-beacon.md`.

This spec supersedes parts of `escalation-engine` without editing it (see "Superseded and amended items of `escalation-engine`"). The Virtual_Light (M7) is unchanged. Topic, fields and levels come only from the contract and are not restated here. Requirements 3 to 5 apply the device rules of the contract to the Beacon; the contract stays their source.

## Glossary

- **Core**: The Sirenus services in `services/` that open, escalate and close Incidents.
- **Escalation_Engine**: The M3 module (`escalation-engine`) that owns Incidents, Timeline_Events and the light effect.
- **Light_Publisher**: The part of the Escalation_Engine that sends the light state to the Signal_Topic (the M3 `publishLight` seam).
- **Signal_Topic**: The shared MQTT topic defined by `contracts/device-signal`.
- **Signal_Message**: One message on the Signal_Topic.
- **Incident**: One record opened by a page and closed when the alarm returns to OK, as defined in `escalation-engine`.
- **Current_State**: Read from one consistent read of the Incident item: its id; level 0 if the Incident is closed, otherwise its light level; and its `seq` counter.
- **Beacon**: The ESP32 device with a WS2812 strip that shows the Signal_Message.
- **Firmware**: The program on the Beacon.
- **Level_Pattern**: The colour and blink pattern the Beacon shows for a level.
- **No_Signal_State**: The Beacon state when it is connected and has no valid Signal_Message.
- **Offline_State**: The Beacon state when Wi-Fi or MQTT is down.
- **Virtual_Light**: The web copy of the Beacon, driven by timeline events (M7).

## Requirements

### Requirement 1: Publish the current state

**User Story:** As an on-call engineer, I want the light to show the true state of the Incident, so that a late or repeated publish never leaves the wrong colour.

#### Acceptance Criteria

1. WHEN the Light_Publisher is called for an Incident, THE Light_Publisher SHALL read the Incident again with a consistent read before it publishes.
2. WHEN the Light_Publisher is called, THE Light_Publisher SHALL publish the Current_State, whatever level the call asked for.
3. WHEN an Incident is acked, THE Escalation_Engine SHALL leave the Current_State level unchanged.
4. THE Light_Publisher SHALL publish each Signal_Message with QoS 1 and the retained flag set.
5. IF a Signal_Message is not valid against `contracts/device-signal/v0/schema.json`, THEN THE Light_Publisher SHALL publish nothing, write exactly one log line and finish without an error.
6. IF the Incident cannot be found when the Light_Publisher reads it, THEN THE Light_Publisher SHALL publish nothing, write exactly one log line and finish without an error.
7. IF the Incident is open and its item has no light level, THEN THE Light_Publisher SHALL publish nothing, write exactly one log line and finish without an error.
8. WHEN the Light_Publisher has published, THE Light_Publisher SHALL read the Incident again, and IF the Current_State changed, THEN publish the new Current_State, at most 3 publishes per call.
9. WHEN every Light_Publisher call has finished, THE retained Signal_Message SHALL have the Incident's id and the Current_State level.

### Requirement 2: Failure and logging

**User Story:** As an on-call engineer, I want a broken light path never to stop the Incident, so that the call and the timeline still work.

#### Acceptance Criteria

1. IF a publish fails, THEN THE Light_Publisher SHALL write exactly one failure log line with the Incident_Id and the level, and finish without an error.
2. IF the read of the Incident fails, THEN THE Light_Publisher SHALL write exactly one failure log line with the Incident_Id, publish nothing and finish without an error.
3. IF a publish or an Incident read fails, THEN THE Light_Publisher SHALL leave the timeline and the Incident record unchanged.
4. WHEN a publish succeeds, THE Light_Publisher SHALL write exactly one `light_published` log line with the Incident_Id, the level and the `seq`.
5. THE Escalation_Engine SHALL keep the existing `light_set_stub` log line of the light step unchanged.
6. WHEN the Light_Publisher runs, THE Light_Publisher SHALL take the IoT endpoint and the topic name from its environment.
7. IF the IoT endpoint or the topic name is missing, THEN THE Light_Publisher SHALL write exactly one failure log line and finish without an error.
8. WHERE no device is registered, THE Core SHALL accept Incidents, escalate and close them without error.
9. IF a Light_Publisher call has not finished 2 seconds after it started, THEN THE Light_Publisher SHALL stop, write exactly one log line and finish without an error.
10. IF a publish fails and time is left before the 2-second limit of 2.9, THEN THE Light_Publisher SHALL retry that publish once, counted in the bound of 1.8.

### Requirement 3: Level patterns on the Beacon

**User Story:** As an on-call engineer, I want the Beacon to show each level in a clear pattern, so that I can read severity from across the room.

#### Acceptance Criteria

1. WHEN the Beacon applies level 0, THE Beacon SHALL show steady green with no blinking or breathing.
2. WHEN the Beacon applies level 1, THE Beacon SHALL show yellow with a slow breathe.
3. WHEN the Beacon applies level 2, THE Beacon SHALL show red blinking at 1 flash per second.
4. WHEN the Beacon applies level 3, THE Beacon SHALL show a red fast blink of about 3 flashes per second and never more than 3 in any one-second window.
5. THE Beacon SHALL keep the strip brightness at or below a fixed cap.
6. WHILE the Beacon waits for the network, THE Beacon SHALL keep its animation running without gaps.
7. WHEN the Beacon applies a new level, THE Beacon SHALL drop the previous pattern.

### Requirement 4: Applying Signal_Messages

**User Story:** As an on-call engineer, I want the Beacon to ignore stale and broken messages, so that the light never goes back to an old state.

#### Acceptance Criteria

1. WHEN the Beacon receives a valid Signal_Message and has applied none since power-on or since the last empty payload, THE Beacon SHALL apply it.
2. WHEN the Beacon receives a valid Signal_Message with an `incidentId` different from the last applied one, THE Beacon SHALL apply it.
3. WHEN the Beacon receives a valid Signal_Message with the last applied `incidentId` and a `seq` equal to or higher than the last applied one, THE Beacon SHALL apply it.
4. IF the Beacon receives a valid Signal_Message with the last applied `incidentId` and a lower `seq`, THEN THE Beacon SHALL keep its current state and its last applied `incidentId` and `seq`.
5. IF the Beacon receives an invalid Signal_Message or an unknown `schemaVersion`, THEN THE Beacon SHALL keep its current state and its last applied `incidentId` and `seq`.
6. WHEN the Beacon receives an empty payload, THE Beacon SHALL show the No_Signal_State and clear its last applied `incidentId` and `seq`.
7. THE Beacon SHALL subscribe only to the Signal_Topic.
8. THE Beacon SHALL publish no MQTT messages.

### Requirement 5: Connection, boot and recovery

**User Story:** As an on-call engineer, I want a dead link to look different from "all is well", and the Beacon to recover by itself, so that I never trust a false green.

#### Acceptance Criteria

1. WHEN the Beacon connects, THE Beacon SHALL authenticate with the certificate and key of its own thing and use the thing name as client id.
2. WHEN the Beacon connects or reconnects, THE Beacon SHALL subscribe to the Signal_Topic.
3. WHILE the Beacon has not completed its first successful connection since boot, THE Beacon SHALL show the Offline_State.
4. WHILE the Beacon is connected and has no applied Signal_Message, THE Beacon SHALL show the No_Signal_State.
5. WHEN Wi-Fi or MQTT goes down, THE Beacon SHALL show the Offline_State.
6. WHEN the Beacon reconnects and a retained Signal_Message exists, THE Beacon SHALL apply it and leave the Offline_State.
7. WHEN the Beacon reconnects, THE Beacon SHALL show the last applied level, or the No_Signal_State if it has none, until a Signal_Message arrives.
8. WHEN the Beacon restarts after a power cycle and connects, THE Beacon SHALL show the level of the retained Signal_Message.
9. WHILE the Beacon is not connected, THE Beacon SHALL retry at fixed intervals without random jitter.
10. THE Beacon SHALL show the Offline_State and the No_Signal_State each in a colour and pattern that differs from all four Level_Patterns and from each other.

### Requirement 6: Secrets and hardware settings

**User Story:** As the owner, I want no secret in the repository, so that the Beacon can be built from a clean checkout.

#### Acceptance Criteria

1. THE Firmware SHALL read the Wi-Fi credentials, endpoint, thing name, certificate, private key and root CA from one git-ignored header.
2. THE Firmware folder SHALL contain a committed example of that header with placeholder values only.
3. THE Firmware SHALL take the LED data pin, the LED count and the brightness cap from fixed settings in code, not from the git-ignored header.
4. THE Firmware SHALL NOT write any value from the git-ignored header to the serial log.

## Superseded and amended items of `escalation-engine`

- Design "Light effect": superseded. No device shadow; the Light_Publisher publishes the Current_State to the Signal_Topic. The seam, the callers and "failure is logged, not thrown" stay.
- Task 1.6: the `publishLight` body is replaced; callers and the M3 tests for 1.6 are unchanged.
- Design "Configuration": its statement that M3 needs no IoT value is superseded by 2.6.
- Design "Log `msg` catalogue": every value stays; `light_published` and the failure values are added.
- `light_set` Timeline_Event: shape and commit before the effect are unchanged.
- Incident item: gains a light-level field, written in the same transaction as every `light_set` Timeline_Event (the M3 timeline writer and the resolve transaction). The `level` field keeps its M3 meaning.
