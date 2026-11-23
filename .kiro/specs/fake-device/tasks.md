# Implementation Plan: fake-device

## Overview

Build `scripts/fake-device/` as described in [design.md](design.md): first the package and the pure core (`src/core/`), then the I/O shell (`src/io/`, `src/main.ts`), then the shell tests. Paths below are relative to `scripts/fake-device/`. Property tests use the properties P1 to P13 in the design.

## Tasks

- [x] 1. Package setup
  - [x] 1.1 Create `package.json`, `package-lock.json`, `tsconfig.json` and the Vitest config
    - Scripts `start`, `test`, `typecheck`; `engines.node >= 22.18`; exact version pins; strict TypeScript, no build step (see design Decisions)
    - `tsconfig.json`: `allowImportingTsExtensions`, `erasableSyntaxOnly`, `verbatimModuleSyntax`; relative imports use the `.ts` extension; `include` reaches `../../contracts/device-signal/v0/types.ts` for the type-only import
    - Dev dependency `fast-check` pinned at `4.10.2`, the version `services/package.json` uses

- [x] 2. Pure core
  - [x] 2.1 Implement `src/core/args.ts`
    - Modes, defaults and argument errors as in the design "Argument parsing"
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 2.5_

  - [x] 2.2 Write property tests for argument parsing in `tests/core/args.test.ts`
    - **Property 9: valid settings round-trip through parsing**
    - **Property 10: invalid name, timeout or flag returns a named error**
    - **Validates: Requirements 1.1, 1.3, 1.5, 2.2, 2.3, 2.4**

  - [x] 2.3 Implement `src/core/outputs.ts`
    - Outputs-file validation and Thing_Name resolution as in the design "Outputs resolution"
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5_

  - [x] 2.4 Write property test for Thing_Name resolution in `tests/core/outputs.test.ts`
    - **Property 11: one match resolves, none is "device not registered", several is "ambiguous"**
    - **Validates: Requirements 3.2, 3.3, 3.4**

  - [x] 2.5 Implement `src/core/rules.ts`
    - Message rules and `seq` rule as in the design "Message rules"; validator is passed in
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7_

  - [x] 2.6 Write unit tests for the message rules in `tests/core/rules.test.ts`
    - Every file in `contracts/device-signal/v0/examples/valid/` is applied and every file in `.../invalid/` is invalid
    - Empty payload gives no signal; lower `seq` drops; equal or higher applies; a different `incidentId` always applies
    - _Requirements: 5.1, 5.3, 5.4, 5.5, 5.6, 5.7_

  - [x] 2.7 Write property tests for the message rules in `tests/core/rules.property.test.ts`
    - **Property 1: invalid payload leaves the state unchanged**
    - **Property 2: lower `seq`, same incident, is dropped**
    - **Property 3: equal or higher `seq`, same incident, is applied**
    - **Property 4: a different incident or no state always applies**
    - **Property 5: empty payload gives no signal and clears the state**
    - **Property 13: contract examples are applied or invalid as their folder says**
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7**

  - [x] 2.8 Implement `src/core/lines.ts`
    - Probe and retained line builders and pair dedup as in the design "Pair dedup" and "Line construction"
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 8.1, 8.2, 8.3, 8.4, 9.3, 9.4, 9.5, 9.6_

  - [x] 2.9 Write unit tests for probe lines in `tests/core/lines.test.ts`
    - A `level` line has exactly the seven fields; one line per (`incidentId`, `level`) pair; `drop`, `invalid`, `no-signal`, `offline` and `ready` shapes
    - _Requirements: 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 8.1, 8.2, 8.3, 8.4_

  - [x] 2.10 Write property tests for line construction in `tests/core/lines.property.test.ts`
    - **Property 6: each pair yields a level line once**
    - **Property 7: the level line has exactly seven fields with the right values**
    - **Property 8: every line is one JSON object with `event` and no newline**
    - **Validates: Requirements 6.1, 6.2, 7.1, 7.3, 7.4, 7.5, 7.6, 7.7, 9.3**

  - [x] 2.11 Implement `src/core/show.ts`
    - One template per line kind; level names from the Contract table; colour flag from the shell
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.9_

  - [x] 2.12 Write unit tests for show lines in `tests/core/show.test.ts`
    - Level-name lookup matches the contract README; no escape codes when colour is off
    - _Requirements: 6.1, 6.9_

  - [x] 2.13 Implement `src/core/errors.ts`
    - Secret-safe stderr line construction with the allow list in the design "Error Handling"
    - _Requirements: 3.7, 10.1, 10.2, 10.5_

  - [x] 2.14 Write property test for secret-safe error lines in `tests/core/errors.test.ts`
    - **Property 12: no line contains raw third-party text (SDK, TLS or MQTT error messages, certificate-like or key-like blocks)**
    - Allow-listed parts (code or name, parameter path, file path, user-typed flag or value) may appear and are not asserted absent
    - **Validates: Requirements 10.2, 10.5**

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. I/O shell
  - [x] 4.1 Implement `src/io/sinks.ts`
    - Stdout and stderr writers; JSON Lines only on stdout in `probe` and `retained`
    - _Requirements: 7.1, 10.4_

  - [x] 4.2 Implement `src/io/ssm.ts`
    - Parallel certificate and key reads; failure becomes a Setup_Error with the parameter path only
    - _Requirements: 3.6, 3.7, 10.2, 10.5_

  - [x] 4.3 Implement `src/io/mqtt.ts`
    - Connection, QoS 1 subscribe after every connect, own fixed-delay reconnect loop, Ready on grant, queue before grant, no publish
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 7.2_

  - [x] 4.4 Implement `src/main.ts`
    - Startup order, Timeout and signal handlers at process start, per-mode output, retained first-message-wins, single exit function
    - Stdout is flushed before the process ends (set the exit code and close cleanly, or wait for the write callback), so the single `retained` line is not lost on a pipe
    - In `retained` mode a signal, including during startup, closes the connection, writes nothing to stdout and exits 1
    - _Requirements: 6.3, 6.7, 6.8, 7.2, 8.4, 9.1, 9.2, 9.3, 9.7, 9.8, 10.1, 10.3, 10.4_

- [x] 5. Shell and guard tests
  - [x] 5.1 Write shell tests in `tests/io/shell.test.ts` with a fake MQTT client, fake SSM client and fake timers
    - Ready only after grant; message before grant is queued; rejection retry; fixed reconnect delay; re-subscribe; no publish
    - Exit codes and stdout/stderr for each timeout case; signals; `retained` first message wins; nothing on stdout before an exit-1 before Ready
    - A rejected subscription grant (connection open, then closed) and a failed connect each write only the stderr line, nothing to stdout, and no offline line or event
    - `retained` first message: the line is flushed on a pipe
    - A signal in `retained` mode, including during startup, exits 1 with empty stdout
    - _Requirements: 4.3, 4.4, 4.5, 4.6, 4.7, 6.7, 6.8, 7.2, 8.4, 9.1, 9.2, 9.3, 9.7, 9.8, 10.3, 10.4_

  - [x] 5.2 Write the core import guard and the type-stripping smoke test in `tests/guard.test.ts`
    - Import every `src/core/` file with the AWS SDK and MQTT library blocked; run `node src/main.ts` with a bad mode and check the Setup_Error and exit 1
    - _Requirements: 2.1, 10.1_

  - [x] 5.3 Write secret-leak tests in `tests/io/secrets.test.ts`
    - Run each error path with a known certificate and key text and check stdout, stderr and the filesystem for it
    - _Requirements: 3.7, 10.2, 10.5_

- [x] 6. Final checkpoint - `npm test` and `npm run typecheck` pass in `scripts/fake-device/`
  - Ensure all tests pass, ask the user if questions arise.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "2.3", "2.5", "2.8", "2.11", "2.13"] },
    { "id": 2, "tasks": ["2.2", "2.4", "2.6", "2.9", "2.12", "2.14", "4.1", "4.2"] },
    { "id": 3, "tasks": ["2.7", "2.10", "4.3"] },
    { "id": 4, "tasks": ["4.4"] },
    { "id": 5, "tasks": ["5.1", "5.2", "5.3"] }
  ]
}
```
