# Design Document

## Overview

The Fake_Device is a small Node program in `scripts/fake-device/` that acts as a light device built from the [device-signal contract](../../../contracts/device-signal/README.md) alone. It has three modes (`show`, `probe`, `retained`) and never publishes. Requirements are in [requirements.md](requirements.md); the input brief is `docs/briefs/m6-fake-device.md`.

The design splits the program in two. A **pure core** holds every rule that decides what the light does and what line is printed, with no I/O and no clock. An **I/O shell** holds the CLI entry, the outputs file, SSM, MQTT, the timers and the writes to stdout and stderr. The shell only moves data between the outside world and the core.

Contract fields, the topic, the level table and the rules for devices are not restated here. They are in the contract README and `contracts/device-signal/v0/schema.json`.

## Architecture

```mermaid
flowchart LR
  Args[arg parser] --> Main
  Out[outputs file] --> Main
  SSM[(SSM cert + key)] --> Conn[MQTT connection]
  Main --> Conn
  Conn -- payload + retain flag --> Rules[message rules]
  Rules -- decision --> Fmt[line builders]
  Fmt --> Sink[stdout / stderr]
  Timer[timeout + signals] --> Main
```

Startup order is fixed, because it decides which failures are Setup_Errors (no connection attempted) and which are connection errors:

1. Parse arguments.
2. Read the Outputs_File and resolve the Thing_Name.
3. Read certificate and key from SSM.
4. Connect, subscribe, wait for the grant, then handle messages.

Steps 1 to 3 finish before any connection to the IoT endpoint. A failure in them is a Setup_Error (10.1). The Timeout timer and the signal handlers are installed at process start, before step 1 ends, so a slow SSM read counts against the Timeout as the Glossary says. A signal during steps 1 to 3 writes nothing to stdout and exits 0 in `show` and `probe`, and 1 in `retained` (6.8, 9.2, 9.8).

### Decisions

- **Pure core separate from I/O shell.** The rules (5.x, 6.1, 6.2, 7.3, 7.4) are where bugs would be; they must be testable without a broker.
- **Node type stripping, no build step.** The brief fixes `engines.node >= 22.18` and the start line `node scripts/fake-device/src/main.ts`. A build output could go stale.
- **Reconnect delay fixed at 5 seconds, no jitter.** Short enough for a link flap to recover inside a golden-path run, long enough not to hammer IoT Core on a denied policy. No jitter, because nothing in Sirenus is random.
- **Port 8883.** Standard MQTT over TLS; IoT Core accepts mutual TLS on it with no extra setup.
- **Own reconnect loop, library reconnect off.** The library has its own period and re-subscribe behaviour. An own loop makes "fixed delay" and "subscribe after every connect" (4.3, 4.4) explicit and testable.
- **Broker certificate checked against the runtime's bundled trust roots.** Requirement 4.2. Node already carries Amazon Root CA 1; a CA file would be one more thing to keep right.
- **Schema read from the repo at run time, never copied.** The contract is the seam. The program finds `contracts/device-signal/v0/schema.json` relative to its own file, so a schema change needs no code change.
- **One validator, built at startup with the ajv 2020 build and ajv-formats.** The schema is draft 2020-12 with a date-time format. One compiled validator serves every message.
- **`DeviceSignalV0` is a type-only import.** Type stripping removes it, so the only runtime dependency on `contracts/` is the schema file. The shape is never redefined locally.
- **Dependencies as in the brief.** `mqtt`, `@aws-sdk/client-ssm`, `ajv`, `ajv-formats`, plus dev tools. Exact versions live in `package.json`.
- **`fast-check` as a dev dependency, pinned to the version `services/package.json` uses.** One property library across the repo, so P1 to P13 stay property tests.

## Components and Interfaces

All paths are under `scripts/fake-device/`. One folder holds pure code and one holds I/O, so the dependency direction is visible in the tree.

```text
package.json, package-lock.json, tsconfig.json
src/main.ts          entry; wires shell to core; owns timers, signals, exit
src/core/rules.ts    classify a payload against the Applied_State; seq rule
src/core/lines.ts    probe and retained line construction; pair dedup
src/core/show.ts     human-readable line templates
src/core/args.ts     argument parsing and validation
src/core/outputs.ts  outputs-file validation; Thing_Name resolution
src/core/errors.ts   secret-safe stderr line construction
src/io/ssm.ts        certificate and key reads
src/io/mqtt.ts       connect, subscribe, reconnect loop
src/io/sinks.ts      stdout and stderr writers
tests/               Vitest, mirrors src/
```

`src/core/` imports nothing from `src/io/`, the AWS SDK or the MQTT library. A test enforces it (see Testing Strategy).

### Pure core

**Message rules.** One step takes the Applied_State and a raw payload and returns one decision (no signal, invalid, dropped, applied) and the next Applied_State. Empty is checked before parsing, so an empty payload is never reported as invalid JSON. Bad JSON and a schema failure both become "invalid", because no consumer needs the difference (5.3, 5.4). The `seq` comparison runs only for the same `incidentId`; a different one always applies because `seq` restarts per incident (contract rule 2). An equal `seq` applies, so a retained re-delivery after a reconnect is harmless (5.6). The compiled validator is passed in by the shell, so the core reads no files.

**Pair dedup.** The set of (`incidentId`, `level`) pairs already announced belongs to the run, is held in memory, and is shared by `show` and `probe`, so 6.1/6.2 and 7.3/7.4 use one rule. A reconnect does not clear it: the retained message returns on re-subscribe and must not print a second line. A No_Signal does not clear it either; the output is a log of changes, and the brief says "the first time".

**Line construction.** Each `event` name has a fixed field list, and lines are built by naming fields, never by spreading the message. A new contract field therefore cannot leak into the output, and the Level_Line has exactly the seven fields of 7.3. `receivedAt` is formatted in one place from a clock value passed in by the shell (7.7). `retained` is the MQTT flag copied as a boolean (7.6). The `retained` mode uses the same builders (9.4 to 9.6).

**Show lines.** One template per kind of line, as the UI does for status lines. The level names are a four-entry lookup pinned by a test to the contract README. The colour flag comes from the shell (6.9); the core only decides whether to add escape codes.

**Argument parsing.** Hand-written, no library: the interface is fixed and small. It returns settings or a named error (Requirement 2). The Timeout default depends on the mode (Glossary).

**Outputs resolution.** Takes the parsed Outputs_File and the Name. Matching is on the suffix `-<name>`, so the prefix is whatever infra chose. A name that is a suffix of another entry (for example `sim-1` and `old-sim-1`) is reported "ambiguous" rather than guessed (3.2 to 3.4).

### I/O shell

**SSM.** The certificate and the key (with decryption) are read in parallel with the caller's default credential chain and the outputs region. A failure is a Setup_Error naming the parameter path (10.2); no retry beyond the SDK default.

**Secrets stay in memory.** The two values go straight from the SSM response into the connection options and nowhere else. They are never written to a file, a temp path, an environment variable or a log field. The options object is built once and reused for reconnects (3.7, 10.5).

**MQTT connection.** One client, TLS with the device certificate and key, client id equal to the Thing_Name. The shell subscribes at QoS 1 after every connect. On close or a failed connect it waits the fixed delay and connects again. The shell has no code path that publishes; a test asserts the fake client saw none (4.7).

**Ready on grant.** Ready means the SUBACK granted the subscription, not that TLS is up. Reason: a connected client with a denied subscription receives nothing, and `probe` would then report a light that cannot change. A rejected grant writes the stderr line (4.6), closes that connection and takes the normal reconnect path. Ready is emitted again after each re-subscribe (7.2).

**Message ordering.** The library may deliver the retained message before the subscribe callback runs. The shell queues any message that arrives before the grant and handles it right after Ready. Reason: `ready` must precede every `level` line, and a rejected subscription must not leak message lines to stdout (10.4). Messages are then handled one at a time in arrival order; the core has no concurrency.

**Sinks.** Stdout and stderr writers add the newline. `probe` and `retained` write only JSON Lines to stdout (7.1). Everything else, including connection errors, goes to stderr.

**Timers and signals.** One timer for the Timeout, started at process start. When it fires it checks one flag, "Ready ever reached":

- `probe`, Ready reached: close and exit 0 (9.1).
- `retained`, Ready reached, no message: the 9.7 line, exit 1.
- `probe` or `retained`, Ready never reached: the 10.3 line, exit 1.
- `show` has no timer.

Interrupt and termination signals close the connection and write nothing to stdout in every mode. `show` and `probe` exit 0 (6.8, 9.2). `retained` exits 1, also during startup (9.8). Reason: `scripts/golden-path.sh` pipes `retained` through `head -n 1`, and exit 0 with empty stdout would look like success. The close is bounded to 2 seconds so a dead link cannot keep the process alive; the process then exits anyway.

**Retained mode, first message wins.** The first message handled after Ready fixes the single output line. The shell sets a done flag before writing, so a second message in the same tick is discarded. The first message counts whether valid, empty or invalid (9.3 to 9.6). It cannot be dropped by the `seq` rule, because the Applied_State is none.

**Exit once.** All exits go through one function. The first path to decide wins and later events are ignored, so nothing writes to stdout after an exit-1 decision. The function sets the exit code and lets the process end after a clean close, or waits for the stdout write callback, so the single `retained` line is flushed and never lost on a pipe (9.3).

## Data Models

Three small in-memory models:

- **Settings:** mode, Name, Timeout, outputs path, colour flag. Built once by the argument parser.
- **Run state:** the Applied_State, the announced pairs, the Ready-ever flag and the done flag for `retained`. Dedup state lives for the process only. Reconnects keep it; only No_Signal clears the Applied_State (5.2).
- **Decision:** the result for one payload: no signal, invalid, dropped (with the message) or applied (with the message and whether its pair is new).

Message types come from the generated `DeviceSignalV0` type. The Outputs_File keys are the ones named in the brief and are checked by name in `src/core/outputs.ts`; Terraform owns the file.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Properties cover the pure core only. MQTT, SSM and process behaviour are covered by example tests with fakes.

- P1: for any Applied_State and any non-empty payload that is not valid JSON or fails the schema, the decision is invalid and the state is unchanged (5.3, 5.4)
- P2: for any Applied_State and any valid message with the same `incidentId` and a lower `seq`, the decision is dropped and the state is unchanged (5.5)
- P3: for any Applied_State and any valid message with the same `incidentId` and an equal or higher `seq`, the message is applied and becomes the state (5.6)
- P4: for any valid message, when the Applied_State is none or has another `incidentId`, the message is applied whatever its `seq` (5.7)
- P5: for any Applied_State, an empty payload gives no signal and the state becomes none (5.1, 5.2)
- P6: for any sequence of valid messages, each (`incidentId`, `level`) pair yields a level line on its first application and never again (6.1, 6.2, 7.3, 7.4)
- P7: for any applied message, retain flag and clock value, the Level_Line has exactly the seven fields, `at` equal to the message `at`, `retained` a boolean equal to the flag, and `receivedAt` a UTC ISO string with milliseconds and a trailing `Z` (7.3, 7.5, 7.6, 7.7)
- P8: for any line built for `probe` or `retained`, it parses as one JSON object with an `event` field and holds no newline (7.1, 9.3)
- P9: for any valid mode, name and timeout, parsing the rendered arguments returns those settings (1.1, 1.3, 1.5)
- P10: for any name outside the allowed characters or length, any non-positive or non-numeric timeout, or any unknown flag, parsing returns an error naming it (2.2, 2.3, 2.4)
- P11: for any device list and Name, resolution returns the entry when exactly one ends in `-<name>`, "device not registered" when none does and "ambiguous" when several do (3.2, 3.3, 3.4)
- P12: for any SDK, TLS or MQTT error message and any certificate-like or key-like block, no stdout or stderr line built from the error contains that raw text; allow-listed parts (code or name, parameter path, file path, user-typed flag or value) may appear (10.2, 10.5)
- P13: for every file in `contracts/device-signal/v0/examples/valid/` the decision is applied, and for every file in `.../invalid/` it is invalid (5.4)

## Error Handling

**Setup_Errors** (bad arguments, missing or incomplete outputs, unresolved Thing_Name, SSM failure, unreadable certificate or key) write one stderr line naming the cause and exit 1 with no connection attempt (10.1).

**Secret-safe lines.** A stderr line is fixed text plus a short allow list of parts: the error's code or name, the parameter path, the file path, and the flag or value the user typed. The raw message of an SDK, TLS or MQTT error is never copied in. Reason: such messages can echo request parameters, and never passing third-party text through is the only sure way to keep certificate, key, credentials and parameter values out. The allow list lives in `src/core/errors.ts` and P12 pins it. Debug logging of the MQTT library and the AWS SDK stays off.

**Connection failures** (bad certificate, denied policy, TLS error) write one stderr line when they happen, in every mode, then the reconnect delay runs (4.5). The offline line (6.7) or event (8.4) is written only when a connection is lost after Ready was reached. A failed connect writes only the stderr line, because stdout stays empty before Ready (7.1, 10.4).

**Subscription rejection** writes its one stderr line, then closes the connection and reconnects (4.6). That close is not a loss after Ready, so it writes no offline line or event (6.7, 8.4, 10.4).

**Invalid and dropped payloads** never throw. They become lines in `show` and `probe`, and in `retained` only the first message matters (9.6).

**Timeouts** use two different stderr lines, "never ready" and "ready but no retained message", so the golden-path script can tell a bad link from an empty topic (10.3, 9.7).

## Testing Strategy

PBT applies to the core: pure code with large input spaces. The shell is covered by example tests with fakes.

- Property tests use `fast-check` (same pin as `services/`) with Vitest, 100 runs minimum, one test per property P1 to P13, tagged `Feature: fake-device, Property <n>: <text>`.
- Shell example tests use a fake MQTT client, a fake SSM client and fake timers: Ready only after grant, message before grant queued, rejection retry, fixed reconnect delay, re-subscribe on reconnect, no publish, exit codes and stdout/stderr per timeout case, signals (exit 0 in `show` and `probe`, exit 1 with empty stdout in `retained` including startup, 9.8), no offline line on a failed connect or rejected subscription, retained first message wins, nothing on stdout before an exit-1 before Ready.
- A guard test imports every file in `src/core/` with the AWS SDK and MQTT library blocked.
- A smoke test runs `node src/main.ts` with a bad mode to prove type stripping works with no build.
- Owner checks and the golden-path run are in the brief under "Done when".

## Open Questions

None.
