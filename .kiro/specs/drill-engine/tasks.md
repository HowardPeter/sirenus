# Implementation Plan

## Overview

Build order follows the brief: scenario 1 with the API, worker and state machine first, then scenarios 2 and 3, then the intro audio. All code is in `demo-harness/`. Design decisions are in `design.md`; tasks point to them. If late, cut scenario 3, then scenario 2, then the intro audio. Never cut max duration, safety stop or cleanup.

## Tasks

- [x] 1. Test runner and build
  - [x] 1.1 Add Vitest and the `test` script to `demo-harness/package.json`
    - Dev dependency only; `dependencies` does not grow.
    - _Requirements: 10.4_
  - [x] 1.2 Add a separate esbuild call for `drill-api` and `drill-worker`
    - Output `dist/drill-api.mjs` and `dist/drill-worker.mjs`, JSON inlined. The M1 build calls and bundles stay unchanged.
    - _Requirements: 4.5_

- [x] 2. Scenarios
  - [x] 2.1 Create `scenarios/the-regex.json`
    - Texts exactly as in the brief. FIS `invocation-error`, PT10M, `maxDurationSeconds` 600.
    - _Requirements: 1.1, 1.2, 1.5, 1.7_
  - [x] 2.2 Create `src/drill/scenarios.ts` and its validation test
    - Load, shape check, lookup and list reply (no fault parameters). Test covers every file: unique ids and `order`, https url, text length, no `<` or `>`, total FIS length equals `maxDurationSeconds`.
    - _Requirements: 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 8.1_

- [x] 3. Run record and store
  - [x] 3.1 Create `src/drill/run.ts`
    - Run_Record type, phase times, `toRunReply`, write-once end reason.
    - _Requirements: 3.8, 6.6, 7.1, 7.2, 7.3, 10.3_
  - [x] 3.2 Create `src/drill/store.ts` and tests with a fake table
    - Lock (conditional put, 40 min expiry; an expired lock is taken over), day counter (conditional increment), run read and write, `endRequestedAt` write, list with active run first, TTLs.
    - _Requirements: 2.4, 2.6, 2.8, 5.3, 7.4, 7.5, 7.6_

- [x] 4. AWS adapters
  - [x] 4.1 Create `src/drill/alarms.ts`
    - Page alarm and safety alarm state; composite alarm supported.
    - _Requirements: 2.3, 3.5, 6.2_
  - [x] 4.2 Create `src/drill/loadgen-switch.ts`
    - Idempotent on/off that resends the whole schedule.
    - _Requirements: 3.1, 3.6_
  - [x] 4.3 Create `src/drill/faults.ts` for kinds `fis` and `flag`
    - Both behind one interface. `flag` uses the `FaultFlag` type from `src/lib` and `until` = fault start + max duration. `fis` passes the run id as `clientToken` and tag; a test covers a retried inject.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.6, 4.7, 4.8_

- [x] 5. Worker
  - [x] 5.1 Create `src/drill/cleanup.ts` and its tests
    - Every action attempted, first error rethrown, safe to repeat; a failure injected in each action; with no stored experiment id it lists the `FIS_TEMPLATES` experiments and stops those tagged with the run id.
    - _Requirements: 6.3, 6.4, 6.5, 6.7, 6.8_
  - [x] 5.2 Create `src/drill-worker.ts` with ops `begin`, `tick` and `cleanup`
    - End-check order and phase moves per design Architecture. Tests with a fake clock for every phase and end reason, warm-up 120 s, recovery cap 600 s, load gen off only after the page alarm is OK or the cap. `INSUFFICIENT_DATA` while `recovering` ends the run as OK. An FIS experiment in state `failed` while `injecting` goes to `recovering` with End_Reason `failed`, load gen still on. The worker writes with conditional `UpdateItem` only; a test writes End fault between a tick's read and write, and a conditional write failure does not fail the run (returns the stored phase).
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 4.8, 5.1, 5.2, 5.6, 6.1, 6.2, 6.6_
  - [x] 5.3 Create `drill/state-machine.asl.json` and its tests
    - The 10 s loop, retries and the catch-all to `cleanup` on every task state. Tests cover the four end reasons and the failure path.
    - _Requirements: 3.3, 6.3_

- [x] 6. API
  - [x] 6.1 Create `src/drill-api.ts` start and end routes
    - Start sequence and End fault per design. Tests: `busy`, `alarm_active`, `daily_limit`, unknown id, simultaneous starts, state machine start failure, End fault in each phase, `demo` group user.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 5.1, 5.2, 5.3, 5.4, 5.5, 9.2_
  - [x] 6.2 Add read routes and the route families to `src/drill-api.ts`
    - Scenario list, run list and run get; JWT and IAM routes share one path and set the Channel from the route family.
    - _Requirements: 7.4, 7.5, 7.7, 8.1, 9.1, 9.3, 9.4_
  - [x] 6.3 Create golden files in `tests/golden/`
    - One per reply and error including a run with `endRequested` set, a `warming` run (`latestFaultEnd` set) and the End fault in `warming` path (`recovering`, then `done` with `ended`). Handler output is compared to them.
    - _Requirements: 5.1, 7.3, 7.7, 7.8, 10.3_

- [x] 7. Checkpoint: scenario 1 end to end
  - [x] 7.1 Run `npm run build`, `npm test` and `npm run typecheck` in `demo-harness/`
    - The M1 bundles are unchanged. Ask the owner to deploy and run the by-hand checks from the brief through the IAM routes.
    - _Requirements: 6.5, 10.1, 10.5_

- [x] 8. Scenarios 2 and 3
  - [x] 8.1 Create `scenarios/the-slow-morning.json`
    - Chained FIS actions with `startAfter`, total 720 s.
    - _Requirements: 1.1, 1.5, 1.7_
  - [x] 8.2 Create `scenarios/the-silence.json`
    - Kind `flag`, mode `db-timeout`, rate 0.3, 900 s.
    - _Requirements: 1.1, 1.6, 4.2_

- [x] 9. Intro audio
  - [x] 9.1 Add the intro route to `src/drill-api.ts`
    - Polly with the voice from `VOICE_PARAM`, per-scenario memory cache, 404 and 502 cases, tests with a fake Polly client.
    - _Requirements: 8.2, 8.3, 8.4, 8.5_

- [x] 10. Plugin boundary
  - [x] 10.1 Add the import-scan test for `services/` and `web/`
    - Scans the drill sources; the owner builds the core with the demo folders removed.
    - _Requirements: 10.1, 10.2, 10.4, 10.5_

- [x] 11. Final verification
  - [x] 11.1 Run `npm run build`, `npm test` and `npm run typecheck` in `demo-harness/`
    - `git diff --stat` shows `src/catalog.ts`, `src/checkout.ts`, `src/loadgen.ts`, `src/lib/` and `prisma/` unchanged.
    - _Requirements: 4.5, 10.4_

- [x] 12. Drill fixes after the first live run (brief m8-drill-fix, part 2)
  - [x] 12.1 Update the three scenario files and their test
    - `maxDurationSeconds` 180 in all three; FIS durations per design Components table; reword any `story` or `intro` text that promises a duration; extend the scenario test (180, no chain over PT3M).
    - _Requirements: 1.7, 1.9_
  - [x] 12.2 Update `src/drill/run.ts` and `src/drill/store.ts`
    - `WARMUP_SECONDS` 3; optional write-once `failure` on the record and in `toRunReply`; `latestFaultEnd` follows the constant; lock expiry 15 min. The store write condition for `failure` is `endReason` absent only. Tests: inject on the first tick at or after 3 s and never earlier, `failure` write-once, `latestFaultEnd` in `warming`.
    - _Requirements: 2.8, 3.1, 3.2, 6.10, 7.1, 7.3, 7.8_
  - [x] 12.3 Update `src/drill-worker.ts`
    - Recovery cap 240 s; `begin` invokes `LOADGEN_FUNCTION_ARN` once with `InvocationType` `Event` after load gen on. Tests: a `recovering` run ends at 240 s while the page alarm is still `ALARM`; `begin` succeeds when the invoke throws (logged); no env var means no kick.
    - _Requirements: 3.5, 3.6, 3.7, 3.9, 3.10, 3.11_
  - [x] 12.4 Update `src/drill/cleanup.ts`
    - Map the caught error name: `FaultStartDenied` to `fault_start_denied`, `FaultStartFailed` to `fault_start_failed`, anything else or missing to `worker_error`. Write `failure` in the same conditional write as End_Reason `failed` (condition per design). Tests: the mapping; a second cleanup keeps the first value; a run already `ended` that later goes through cleanup has no `failure`; an FIS experiment in state `failed` sets none; a run already `failed` from FIS state `failed` (4.8) that later goes through cleanup still has no `failure`. The write condition is `endReason` absent only.
    - _Requirements: 4.8, 6.3, 6.9, 6.10_
  - [x] 12.5 Update `drill/state-machine.asl.json` and its tests
    - First Wait 3 s between `begin` and the first `tick`; later waits stay 10 s. The Cleanup payload also carries the error name from the Catch result, absent when there is no error. Update the ASL tests (including that the Cleanup payload carries the error name) and add a TestState API test for Begin, first Wait, Tick.
    - _Requirements: 3.1, 3.2, 3.3, 6.9_
  - [x] 12.6 Update `tests/golden/`
    - Add a `done`/`failed` run that carries `failure`; refresh files affected by the new constants (`latestFaultEnd`, phase times); handler output is compared to them.
    - _Requirements: 6.9, 7.3, 7.8, 10.3_
  - [x] 12.8 Create fault start wrapping in `src/drill/faults.ts`
    - `inject` rethrows errors from the fault start call (StartExperiment or the flag write) as `FaultStartDenied` (`AccessDeniedException`, `UnauthorizedOperation`, any name containing `AccessDenied`) or `FaultStartFailed` (anything else). Each rethrown error sets `name` explicitly to "FaultStartDenied" or "FaultStartFailed"; a subclass without an explicit name reports "Error", and cleanup would always map it to `worker_error`. Other steps throw as before. Unit test for both kinds asserts `err.name`, not only `instanceof`.
    - _Requirements: 3.2, 6.9_
  - [x] 12.7 Final verification
    - Run `npm run build`, `npm test` and `npm run typecheck` in `demo-harness/`; `git diff --stat` shows no change in `infra/`, `web/` or `contracts/`.
    - _Requirements: 4.5, 10.1, 10.4_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2", "2.1"] },
    { "id": 1, "tasks": ["2.2", "3.1", "4.1", "4.2", "4.3"] },
    { "id": 2, "tasks": ["3.2"] },
    { "id": 3, "tasks": ["5.1"] },
    { "id": 4, "tasks": ["5.2"] },
    { "id": 5, "tasks": ["5.3", "6.1"] },
    { "id": 6, "tasks": ["6.2"] },
    { "id": 7, "tasks": ["6.3"] },
    { "id": 8, "tasks": ["7.1"] },
    { "id": 9, "tasks": ["8.1", "8.2", "9.1", "10.1"] },
    { "id": 10, "tasks": ["11.1"] },
    { "id": 11, "tasks": ["12.1", "12.2"] },
    { "id": 12, "tasks": ["12.3", "12.8"] },
    { "id": 13, "tasks": ["12.4", "12.5"] },
    { "id": 14, "tasks": ["12.6"] },
    { "id": 15, "tasks": ["12.7"] }
  ]
}
```
