# Requirements Document

## Introduction

The Fake_Device is a command-line light device that follows only the [device-signal contract](../../../contracts/device-signal/README.md). It shares no code with the ESP32 beacon, so it shows that the contract alone is enough to build a device. While no ESP32 exists, it stands in for the hardware, and `scripts/golden-path.sh` runs it as a probe to check the light at golden-path steps 3, 4 and 7 and to measure alarm → light. Input brief: `docs/briefs/m6-fake-device.md`. Fields, topic, levels, transport and the rules for devices come from the contract README and are not restated here.

## Glossary

- **Fake_Device**: the command-line device specified here, started as `node scripts/fake-device/src/main.ts <mode> [flags]`.
- **Contract**: `contracts/device-signal/v0` (README, schema, level table).
- **Outputs_File**: the infra outputs file `infra/outputs/core.json`, or the file given by `--outputs`.
- **Thing_Name**: the entry of the Outputs_File device list that ends in `-<name>`.
- **Name**: the value of `--name`, default `sim-1`.
- **Applied_State**: the last valid, non-dropped message the Fake_Device acted on, or none before the first one.
- **No_Signal**: the state shown for an empty payload, the same as before the first message.
- **Level_Line**: one JSON object with `event` = `level`, as defined in Requirement 7.
- **Ready**: the moment the broker has granted the subscription. A rejected subscription is not Ready.
- **Setup_Error**: a failure before any connection attempt that ends the process: invalid arguments, a missing or incomplete Outputs_File, an unresolved Thing_Name, an unreadable certificate or key (Requirements 2, 3, 10). A failed connect is not a Setup_Error (Requirement 4).
- **Timeout**: the `--timeout` value in seconds, counted from process start. Defaults: 600 for `probe`, 10 for `retained`; `show` has none.

## Requirements

### Requirement 1: Command-line interface

**User Story:** As the golden-path script, I want a fixed command line, so that I can run the device without knowing its internals.

#### Acceptance Criteria

1. WHEN a mode argument of `show`, `probe` or `retained` is given, THE Fake_Device SHALL run that mode.
2. WHEN no mode argument is given, THE Fake_Device SHALL run `show`.
3. WHEN `--name <name>` is given, THE Fake_Device SHALL use that name as the Name, otherwise `sim-1`.
4. WHEN `--outputs <file>` is given, THE Fake_Device SHALL read the Outputs_File from that path, otherwise from `infra/outputs/core.json`.
5. WHEN `--timeout <seconds>` is given, THE Fake_Device SHALL use that value as the Timeout.

### Requirement 2: Argument errors

**User Story:** As the golden-path script, I want bad arguments rejected at once, so that a typo never starts a connection.

#### Acceptance Criteria

1. IF the mode argument is not `show`, `probe` or `retained`, THEN THE Fake_Device SHALL report a Setup_Error naming the invalid mode.
2. IF the Name contains a character other than a letter, digit, `_` or `-`, or is not 1 to 64 characters long, THEN THE Fake_Device SHALL report a Setup_Error naming the invalid name.
3. IF the `--timeout` value is not a number or is 0 or less, THEN THE Fake_Device SHALL report a Setup_Error naming the invalid timeout.
4. IF an unknown flag is given, THEN THE Fake_Device SHALL report a Setup_Error naming the flag.
5. IF a flag is given without a value, THEN THE Fake_Device SHALL report a Setup_Error naming the flag.

### Requirement 3: Inputs

**User Story:** As a developer, I want the device to take all its settings from the infra outputs, so that nothing is hard-coded.

#### Acceptance Criteria

1. WHEN the Fake_Device starts, THE Fake_Device SHALL read the region, IoT endpoint, signal topic, device list and parameter prefix from the Outputs_File.
2. WHEN exactly one device list entry ends in `-<name>`, THE Fake_Device SHALL take it as the Thing_Name.
3. IF no device list entry ends in `-<name>`, THEN THE Fake_Device SHALL report a Setup_Error with the text "device not registered".
4. IF more than one device list entry ends in `-<name>`, THEN THE Fake_Device SHALL report a Setup_Error with the text "ambiguous".
5. IF the Outputs_File is missing or lacks a required value, THEN THE Fake_Device SHALL report a Setup_Error naming the file or the value.
6. WHEN the Thing_Name is resolved, THE Fake_Device SHALL read the device certificate and private key from the parameter store under the parameter prefix and the Name, using the caller's AWS credentials and the outputs region.
7. THE Fake_Device SHALL keep the certificate and key in memory only.

### Requirement 4: Connection

**User Story:** As a device, I want a mutually authenticated connection to the broker that recovers from failures, so that I receive the current state.

#### Acceptance Criteria

1. WHEN the Fake_Device starts, THE Fake_Device SHALL open a TLS connection to the IoT endpoint with the device certificate and key, using the Thing_Name as client id.
2. THE Fake_Device SHALL validate the broker certificate against the trust roots bundled with the runtime and read no CA file.
3. WHEN a connection is established, including each reconnect, THE Fake_Device SHALL subscribe to the signal topic with QoS 1.
4. WHEN a connection is lost or a connect attempt fails, THE Fake_Device SHALL reconnect after a fixed delay with no random jitter.
5. IF a connect attempt fails, for example on a bad certificate, a denied policy or a TLS error, THEN THE Fake_Device SHALL write one stderr line naming the error as soon as it happens, in every mode.
6. IF the broker rejects the subscription, THEN THE Fake_Device SHALL write one stderr line naming the rejection and SHALL retry the connection after the fixed delay.
7. THE Fake_Device SHALL publish no MQTT message on any topic.

### Requirement 5: Message handling

**User Story:** As a device, I want to apply the contract rules to every message, so that the light state is always correct.

#### Acceptance Criteria

1. WHEN a message with an empty payload arrives, THE Fake_Device SHALL treat it as No_Signal.
2. WHEN a No_Signal message arrives, THE Fake_Device SHALL clear the Applied_State to none.
3. IF a non-empty payload is not valid JSON, THEN THE Fake_Device SHALL treat it as invalid and keep the Applied_State unchanged.
4. IF a non-empty payload is valid JSON but fails validation against the Contract schema, THEN THE Fake_Device SHALL treat it as invalid and keep the Applied_State unchanged.
5. IF a valid message has the same `incidentId` as the Applied_State and a lower `seq`, THEN THE Fake_Device SHALL drop it and keep the Applied_State unchanged.
6. WHEN a valid message has the same `incidentId` as the Applied_State and an equal or higher `seq`, THE Fake_Device SHALL apply it.
7. WHEN a valid message arrives while the Applied_State is none, or with an `incidentId` different from the Applied_State, THE Fake_Device SHALL apply it regardless of `seq`.

### Requirement 6: Show mode

**User Story:** As the owner, I want a readable live view of the device, so that I can watch it follow an incident.

#### Acceptance Criteria

1. WHEN a message is applied for an (`incidentId`, `level`) pair not shown before in this run, THE Fake_Device SHALL print one line with the time, the level number and name from the Contract level table, the `incidentId` and the `seq`.
2. WHEN a message is applied for an (`incidentId`, `level`) pair already shown in this run, THE Fake_Device SHALL print no line.
3. WHEN Ready is reached in `show` mode, THE Fake_Device SHALL print one line stating it is connected.
4. WHEN a message is dropped in `show` mode, THE Fake_Device SHALL print one line stating it was dropped, with the `incidentId` and `seq`.
5. WHEN a payload is ignored as invalid in `show` mode, THE Fake_Device SHALL print one line stating it was ignored as invalid.
6. WHEN a No_Signal message arrives in `show` mode, THE Fake_Device SHALL print one line stating no signal.
7. WHEN an established connection is lost after Ready was reached in `show` mode, THE Fake_Device SHALL print one line stating it is offline; a failed connect or a rejected subscription prints no such line (4.5, 4.6).
8. WHEN an interrupt or termination signal arrives in `show` mode, including during startup, THE Fake_Device SHALL close its connection and exit with code 0.
9. WHILE stdout is not a terminal, THE Fake_Device SHALL print no colour codes.

### Requirement 7: Probe ready and level lines

**User Story:** As the golden-path script, I want machine-readable ready and level events, so that I can time alarm → light.

#### Acceptance Criteria

1. WHILE in `probe` mode, THE Fake_Device SHALL write only JSON Lines to stdout, one object per line, each with an `event` field.
2. WHEN Ready is reached, including again after each re-subscribe, THE Fake_Device SHALL write `{"event":"ready","thing":<Thing_Name>}`.
3. WHEN a message is applied for an (`incidentId`, `level`) pair not applied before in this run, THE Fake_Device SHALL write one Level_Line with exactly the fields `event`, `incidentId`, `level`, `seq`, `at`, `receivedAt` and `retained`.
4. WHEN a message is applied for an (`incidentId`, `level`) pair already applied in this run, THE Fake_Device SHALL write no line.
5. THE Fake_Device SHALL set `at` in a Level_Line to the `at` value of the message.
6. THE Fake_Device SHALL set `retained` in a Level_Line to the MQTT retain flag of the message, as a JSON boolean.
7. THE Fake_Device SHALL set `receivedAt` in a Level_Line to the local clock at receipt, as ISO 8601 UTC with milliseconds and a trailing `Z`.

### Requirement 8: Probe drop, invalid, no-signal and offline lines

**User Story:** As the golden-path script, I want machine-readable lines for everything that does not change the light, so that I can tell why it did not change.

#### Acceptance Criteria

1. WHEN a message is dropped by the `seq` rule in `probe` mode, THE Fake_Device SHALL write one line with `event` = `drop` and the fields `incidentId`, `level` and `seq`.
2. WHEN a payload is ignored as invalid in `probe` mode, THE Fake_Device SHALL write `{"event":"invalid"}`.
3. WHEN an empty payload arrives in `probe` mode, THE Fake_Device SHALL write `{"event":"no-signal"}`.
4. WHEN an established connection is lost after Ready was reached in `probe` mode, THE Fake_Device SHALL write `{"event":"offline"}`; a failed connect or a rejected subscription writes nothing to stdout (4.5, 4.6, 10.4).

### Requirement 9: Probe and retained run control

**User Story:** As the golden-path script, I want probe and retained runs to end predictably, so that the script never hangs.

#### Acceptance Criteria

1. WHEN the Timeout elapses in `probe` mode after Ready was reached, THE Fake_Device SHALL close its connection and exit with code 0.
2. WHEN a termination or interrupt signal arrives in `probe` mode, including during startup, THE Fake_Device SHALL close its connection and exit with code 0.
3. WHEN the first message arrives in `retained` mode, THE Fake_Device SHALL write exactly one JSON line to stdout, then close its connection and exit with code 0.
4. WHEN the first message in `retained` mode is valid, THE Fake_Device SHALL write a Level_Line for it.
5. WHEN the first message in `retained` mode is an empty payload that arrives, THE Fake_Device SHALL write `{"event":"no-signal"}`.
6. IF the first message in `retained` mode is invalid, THEN THE Fake_Device SHALL write `{"event":"invalid"}`.
7. IF Ready was reached but no message arrives within the Timeout in `retained` mode, THEN THE Fake_Device SHALL write one stderr line stating that no retained message was received, write nothing to stdout and exit with code 1.
8. WHEN a termination or interrupt signal arrives in `retained` mode, including during startup, THE Fake_Device SHALL close its connection, write nothing to stdout and exit with code 1.

### Requirement 10: Errors and secrets

**User Story:** As an operator, I want clear failures and no leaked credentials, so that I can fix setup problems and share logs safely.

#### Acceptance Criteria

1. IF a Setup_Error occurs, THEN THE Fake_Device SHALL write one line to stderr that names the cause, make no connection to the IoT endpoint and exit with code 1.
2. IF a parameter store read fails, THEN THE Fake_Device SHALL report a Setup_Error naming the parameter path and no part of the value.
3. IF Ready was not reached within the Timeout in `probe` or `retained` mode, THEN THE Fake_Device SHALL write one stderr line stating that it never became ready within the Timeout, distinct from the line in Requirement 9.7, close its connection and exit with code 1.
4. IF the Fake_Device exits with code 1 before Ready in `probe` or `retained` mode, THEN THE Fake_Device SHALL write nothing to stdout.
5. THE Fake_Device SHALL NOT print, log or write to disk the certificate, the private key, AWS credentials or a parameter store value, in any mode and on any error.

## Open Questions

None needs an owner decision. Left for design: reconnect delay, broker port, reading the schema at run time, pure rule functions tested with vitest, Node type stripping with no build step.
