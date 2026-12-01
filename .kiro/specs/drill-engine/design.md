# Design Document

## Overview

The drill backend is two Lambdas, one Step Functions Standard machine and one DynamoDB table, all in `demo-harness/` and deployed by `infra/demo` (names in `docs/briefs/m8-drill-engine-infra.md`). `drill-api` answers HTTP and starts runs. `drill-worker` does one step per call. The state machine only sequences the worker and decides nothing. The core never learns about drills (requirement 10). Every run is a row in the drill table, and the web reads that row.

Decisions:

- **Everything on the demo side.** Own table, own HTTP API, no core change. Deleting `demo-harness/` and `infra/demo` removes the drill and leaves the core working (10.4).
- **State lives in the table, not in the state machine.** Each worker call reads the run, decides from the stored times and writes back. A retried or duplicated call gives the same result, and elapsed time never depends on a counter in the machine. The worker writes only with `UpdateItem` on its own attributes, each write conditioned on the phase it read, and never writes `endRequestedAt` (the API owns it). A write from a stale read fails its condition and the next tick re-reads, so an End fault written between a tick's read and write is not lost (5.6). The worker role has no `PutItem`. A failed phase condition (`ConditionalCheckFailedException`) is not an error: the worker logs it and returns the current stored phase, so the loop continues and the next tick re-reads. Only other errors reach the Catch.
- **One worker, one `op` per call.** One Lambda keeps IAM, bundling and tests in one place. Separate Lambdas per step would multiply roles for no gain.
- **Poll, do not wait for events.** A 10 s Wait plus a `tick` call covers End fault, safety alarm, max duration and FIS state with one code path. Events from FIS or CloudWatch would add three more triggers to test.
- **Scenarios are bundled JSON.** A separate esbuild call builds `drill-api` and `drill-worker` with the JSON inlined, so the Lambdas read no file at runtime. The M1 build calls and bundles stay unchanged (owner decision). Terraform reads the same files for FIS templates (one fact, one place).
- **No second scoring function.** The reply carries the page alarm ARN and the fault window; the web matches the incident and uses `computeMetrics` (10.2, 10.3).

## Architecture

```text
web (JWT)  ─┐                      ┌─► drill table (runs, lock, day counter)
script (IAM)┴─► drill-api ─────────┤
                  │ StartExecution └─► CloudWatch DescribeAlarms (page alarm)
                  ▼
        drill state machine ──► drill-worker ─► Scheduler (load gen on/off)
        (Wait 10 s loop)                    ├─► FIS Start/Stop/Get
                                            ├─► SSM fault flag (kind flag)
                                            └─► CloudWatch DescribeAlarms (page, safety)
```

Run flow (the state machine):

```text
begin → Wait 3 s → tick → (phase is not done) → Wait 10 s → tick → … → phase done → End
any error in any state → Catch → cleanup (sets failed) → Fail
```

- **`begin`** turns load gen on, stamps the `warming` start, then invokes the load gen function once, asynchronously (3.1, 3.8, 3.9). The kick makes traffic flow at once instead of at the next `rate(1 minute)` schedule tick. A failed invoke is logged and ignored because the schedule starts traffic within 60 s anyway; an unset `LOADGEN_FUNCTION_ARN` means no kick, not an error (3.10, 3.11).
- **First wait 3 s, later waits 10 s.** The first wait equals the warm-up, so the first tick may inject: the fault is started (StartExperiment or the flag write) 3 to 5 s after Start (3.2). For `fis` the effect on checkout follows within the FIS extension poll interval, at most 15 s, so the first errors come about 5 to 20 s after Start (3.12). The timing itself is unchanged. Later ticks keep 10 s, which bounds the End fault delay (5.2). The ASL change is in `demo-harness/drill/state-machine.asl.json`.
- **`warming` stays as a phase** although it is short. The web, the run record and cleanup depend on it (3.8, 6.7); it now only means "starting". Time to page after the fault (about 1.5 to 2.5 min) is CloudWatch's floor and nothing here shortens it.
- **`tick`** acts by stored phase: `warming` injects once 3 s have passed; `injecting` checks end conditions; `recovering` waits for the page alarm, then turns load gen off, releases the lock and sets `done`. One op for all phases keeps the machine to a single loop and one catch.
- **Order of end checks while `injecting`** (first match wins, so the End_Reason is deterministic): End fault, safety alarm, max duration, experiment over on its own (3.3, 6.1, 6.2, 4.6). While `warming`, only End fault and safety alarm apply.
- **End fault in `warming`** moves to `recovering` with no fault to remove, then to `done` once the page alarm is OK, with End_Reason `ended` (5.1). One path, no special case in the machine.
- **`recovering` cap** of 240 s (the alarm normally returns to OK in 3 to 4 min; past the cap the run ends and the incident closes by itself) is measured from the stored recovering start (3.5, 3.6). Load gen goes off only in the final tick or in `cleanup`, after the alarm is OK or the cap (3.7).
- **Page alarm "OK" test:** the state is not `ALARM`. `INSUFFICIENT_DATA` counts as OK (owner decision), and load gen keeps data flowing until the end anyway.
- **Machine timing:** the machine has no timeout of its own. A run lasts at most about 3 s + 180 s + 240 s (about 7.5 min with tick delays), far below Standard limits. Every scenario has `maxDurationSeconds` 180 and no FIS action chain is longer than 3 min, so the experiment's own duration is only a safety net (1.7, 1.9). The lock expiry (see Data Models) frees the next start if the machine is lost.

## Components and Interfaces

Files in `demo-harness/` (new; M1 files unchanged, 4.5):

| Path | Role |
| --- | --- |
| `scenarios/*.json` | the three Scenarios (1.x); texts copied from the brief as written; FIS durations: `the-regex` PT3M, `the-slow-morning` slow PT1M then timeout PT2M |
| `src/drill/scenarios.ts` | imports the JSON, validates shape at load, exposes list and lookup |
| `src/drill/run.ts` | Run_Record type, phase transitions, reply mapping (`toRunReply`) |
| `src/drill/store.ts` | all table access: lock, day counter, run read and write |
| `src/drill/faults.ts` | inject and remove for `fis` and `flag`, behind one interface |
| `src/drill/loadgen-switch.ts` | Scheduler on/off (get then update, resending the whole target) |
| `src/drill/alarms.ts` | page and safety alarm state |
| `src/drill/cleanup.ts` | the idempotent cleanup shared by the final tick and the catch branch |
| `src/drill-api.ts` | HTTP handler: routing; JWT and IAM routes share one code path |
| `src/drill-worker.ts` | `op` dispatch: `begin`, `tick`, `cleanup` |
| `drill/state-machine.asl.json` | the machine above; the only placeholder is the worker ARN |
| `tests/golden/*.json` | one file per API reply and error, read by the web tests too |

Decisions on each part:

- **One handler for both route families.** The route key picks the operation; the only difference is the Channel, taken from the route family and never from token claims (7.2, 9.3). Two handlers would copy the same logic twice.
- **No group check, no user identity stored** (9.2, 7.2). API Gateway validates the JWT; the handler never reads claims.
- **Faults behind one interface** (`inject`, `remove`, `isOver`). The worker never branches on kind outside `faults.ts`, so moving a scenario between `fis` and `flag` is data only (4.x).
- **`flag` kind** writes the fault switch with the existing `FaultFlag` shape (type imported from `src/lib`, not copied) and `until` = fault start + `maxDurationSeconds` (4.2). `remove` writes a flag with `until` in the past (4.4). The fault switch code is unchanged.
- **`fis` kind** starts the experiment from the template id mapped in `FIS_TEMPLATES` and stores the experiment id (4.1). `StartExperiment` passes the run id as `clientToken` and tags the experiment with the run id, so a retried `inject` returns the same experiment instead of starting a second one (4.7). `remove` stops it only if still running (4.3). With no stored experiment id (a failure between `StartExperiment` and the run write), cleanup lists running experiments of the templates in `FIS_TEMPLATES` and stops those tagged with the run id (6.8). `isOver` reads experiment state; `completed` and `stopped` count as over (End_Reason `max_duration`). `failed` also counts as over, with End_Reason `failed`, and takes the same path as every other end reason: `recovering`, then `done` once the page alarm is OK. It does not go to the cleanup branch, so load gen stays on until then (4.6, 4.8).
- **`failure` is a short code, not an AWS message**, so the reply leaks no AWS detail. The cause matters because the first live run failed on a missing FIS service-linked role and looked like a drill that did nothing.
- **Failure plumbing has three parts, because cleanup cannot see the caught error by itself.** The ASL Catch stores the error in `$.error`, but an error name such as `AccessDeniedException` does not say that the error happened at fault start (6.9).
  - `inject` in `faults.ts` wraps errors from the fault start call (FIS StartExperiment, the flag write) and rethrows them under a fixed name: `FaultStartDenied` for an access error, `FaultStartFailed` for anything else. Other steps throw as before. The rethrown errors set `name` explicitly, because Step Functions takes the Catch `Error` from the Lambda errorType, which the Node runtime reads from `error.name`; a subclass of Error without an explicit name reports "Error", so cleanup would always map to `worker_error`. Tests assert `name`, not only `instanceof` (6.9). The exact list of names counted as access errors lives in `faults.ts` and is pinned by tests.
  - The ASL Cleanup payload adds the caught error name (`$.error.Error`), left out when there is no error.
  - Cleanup maps `FaultStartDenied` to `fault_start_denied`, `FaultStartFailed` to `fault_start_failed`, and any other or missing name to `worker_error`.
- **`failure` is written in the same conditional write that sets End_Reason `failed`**, conditional on `endReason` absent, so the two cannot disagree (6.10). An FIS experiment in state `failed` (4.8) is an ordinary end through `recovering` and sets no `failure`.
- **The load gen kick** needs an invoke permission for the worker role, which infra provides; the code only needs `LOADGEN_FUNCTION_ARN`.
- **Load gen switch** reads the schedule and resends it whole with the new state, because `UpdateSchedule` replaces the target. It is idempotent: setting the state it already has succeeds.
- **Intro audio** is synthesized by `drill-api` with Polly, using the voice id and engine from the JSON in `VOICE_PARAM` (same shape as the core Voice_Config; parsed locally, not imported from `services/`, which keeps the plugin boundary). The result is cached in module memory per scenario id (8.2, 8.3). A missing parameter or Polly error gives 502 and touches nothing else (8.5). The reply is base64 with `isBase64Encoded`.
- **Scenario list** exposes only `kind` and `maxDurationSeconds` from the fault (8.1). The `intro` text stays in the list so the web can show a transcript; the audio is a separate route.
- **Routes** are exactly the table in the brief; each returns JSON except the intro. `GET /v0/web/drills` takes `limit` (default 20, clamped to 20, never an error).

### Start sequence (race-safe)

Order matters, and each step undoes the previous ones on failure:

1. Unknown scenario → 400 `unknown_scenario` (before any write).
2. Page alarm in `ALARM` → 409 `alarm_active` (before any write).
3. Conditional put of the lock item, allowed when no lock exists or its `expiresAt` is before now (TTL deletion can lag by up to two days, so an expired lock is taken over). A live lock → 409 `busy`. This is the only guard against two simultaneous starts (2.6, 2.8).
4. Conditional increment of the day counter, allowed only while below `DRILL_DAILY_LIMIT`. At the limit → delete the lock, 429 `daily_limit`. The counter increments only after the lock, so a refused `busy` start never spends a daily slot (2.2, 2.4).
5. Put the run item, then `StartExecution` with the run id as the execution name (for tracing; the lock is what prevents a second run).
6. If step 5 fails: mark the run `done` with `failed`, delete the lock, return 5xx (2.7).

The alarm can fire between step 2 and step 3. That is accepted: the drill then ends normally and the incident is simply a real one.

### End fault

`drill-api` writes `endRequestedAt` on the run, conditional on the phase being `warming` or `injecting` and no request stored yet. The next tick reads it. For `recovering` or `done` the condition fails and the handler returns the current run unchanged (5.3). A missing run gives 404 `not_found` (5.4). Only the request time is stored, not the user (7.2). The delay is the 10 s tick plus FIS ramp-down (5.2).

## Data Models

One table, hash `pk`, range `sk`, TTL attribute `expiresAt` (names fixed by the infra brief). No index: the demo starts at most 20 runs a day, so one partition is enough.

| Item | `pk` | `sk` | Purpose |
| --- | --- | --- | --- |
| Run | `RUN` | run id | the Run_Record; the run id is time-sortable, so a reverse Query is "newest first" (7.4) |
| Lock | `LOCK` | `ACTIVE` | holds the active run id and `expiresAt`; deleted when the run ends |
| Day counter | `DAY#<UTC date>` | `COUNT` | runs started that UTC day (2.4) |

- **Run_Record fields:** those of 7.1, plus `endRequestedAt`, the per-phase start times (3.8) and `expiresAt` = ended time + 90 days (7.6). Attribute names live in `src/drill/run.ts` and the golden files.
- **Run reply** comes from the record via `toRunReply`: it drops internal fields (`pk`, `sk`, `expiresAt`), exposes `endRequestedAt` as `endRequested` so the web sees an accepted End fault before the next tick, includes `failure` when set, and adds `latestFaultEnd` (7.3). `latestFaultEnd` is fault start + `maxDurationSeconds`; while `warming` it is requested time + 3 s + `maxDurationSeconds`, so it is never empty (7.8). Times are UTC ISO strings.
- **`endReason` is write-once:** a later `failed` from cleanup cannot overwrite `ended` (6.6). The cleanup write is conditional on `endReason` absent. It sets `endReason` and `failure` together in one write, so a repeated cleanup needs no second branch: the first write sets both and later ones fail the condition. A Run that already ended (for example `ended`, or `failed` from an FIS experiment in state `failed`, 4.8) never gets a `failure` later (6.10).
- **Lock expiry** is 15 minutes (the longest run is about 7.5 min, so the margin stays about 2x) and is checked by the conditional put, not by TTL deletion, which can lag by up to two days. The `expiresAt` TTL only cleans up. The day counter expires after 2 days.
- **Active run:** the lock item names it. The list route reads the lock, returns that run first, then the reverse Query without the duplicate.

### Configuration catalogue (consumed by `infra/demo`)

| Variable | Functions | Meaning |
| --- | --- | --- |
| `DRILL_TABLE` | api, worker | table name |
| `STATE_MACHINE_ARN` | api | machine to start |
| `PAGE_ALARM_NAME`, `PAGE_ALARM_ARN` | api, worker | alarm to read; ARN stored on each run |
| `SAFETY_ALARM_NAME` | worker | safety alarm |
| `DRILL_DAILY_LIMIT` | api | runs per UTC day, default 20 |
| `VOICE_PARAM` | api | SSM name of the core Voice_Config |
| `LOADGEN_SCHEDULE_NAME`, `LOADGEN_SCHEDULE_GROUP` | worker | load gen schedule |
| `LOADGEN_FUNCTION_ARN` | worker | load gen function invoked once at `begin`; optional, unset means no kick |
| `FAULT_FLAG_PARAM` | worker | SSM name of the fault switch |
| `FIS_TEMPLATES` | worker | JSON map scenario id → template id |

Timing constants (warm-up 3 s, first wait 3 s, tick 10 s, recovery cap 240 s, lock expiry 15 min) are code and ASL constants. A missing variable fails the call, with two exceptions: `DRILL_DAILY_LIMIT` has a default and `LOADGEN_FUNCTION_ARN` may be unset.

## Error Handling

- **Refusals** are normal replies with a stable `code` (7.7). Unexpected errors return 500 with code `internal` and no stack or AWS message; details go to logs.
- **A failed phase condition** is not a worker error (see Overview): it never reaches the Catch and never ends a run as `failed`.
- **Any other worker error** fails the state, and the catch-all runs `cleanup`, which sets `failed` and the `failure` code (6.3, 6.9). The machine passes the caught error name to cleanup, and `inject` has already renamed fault start errors, so cleanup knows where the error happened.
- **A failed load gen kick** is logged and ignored; it never reaches the Catch (3.10). The machine retries a throttle or timeout in `begin` and `tick` twice with backoff before the catch applies; `cleanup` retries four times because it matters most.
- **Cleanup attempts every action** (stop experiment, expire flag, load gen off, delete lock), logs each failure, then rethrows the first so the machine ends in a failed state visible in the console (6.4, 6.5). It is safe to repeat.
- **Failure in `warming`** needs no fault removal, but cleanup still turns load gen off and releases the lock (6.7).
- **Backstops** if even cleanup cannot run: the flag's `until`, FIS's own duration and stop condition, and the lock expiry check at the next start.
- **Logs** are one JSON line per op with run id, op, phase and outcome, never tokens, emails or alarm payloads. They go to the demo log groups, not `/aws/lambda/sirenus-demo-`, so they stay out of the Incident screen.
- **Drill off:** nothing here changes when `/drill.json` is absent; the web makes no request.

## Correctness Properties

- P1: a second start while a lock exists never creates a run (2.2, 2.6)
- P2: a refused start (`busy`, `alarm_active`, `daily_limit`, unknown id) leaves no lock and no run (2.2–2.5)
- P3: `busy` never consumes a daily slot (2.2, 2.4)
- P4: `endReason` never changes once set (6.6)
- P5: the end check order is End fault, safety alarm, max duration, experiment over (3.3, 6.1, 6.2)
- P6: a run in `done` has no lock, no running experiment, an expired or absent flag and load gen disabled (6.5)
- P7: load gen stays on while the page alarm is `ALARM` and `recovering` is under 240 s (3.7)
- P8: `tick` applied twice to the same stored state gives the same stored state (3.3, 3.6)
- P9: End fault on `recovering` or `done` changes nothing (5.3)
- P10: for `flag` scenarios `until` equals fault start + `maxDurationSeconds` (4.2)
- P11: cleanup tries every action even if one throws (6.4)
- P12: the Run reply holds no user identity (7.2)
- P13: the drill code imports nothing from `services/` or `web/` (10.4)
- P14: a retried `inject` never yields two running experiments (4.7)
- P15: an End fault written between a tick's read and write is still honoured at the next tick (5.6)
- P16: an expired lock never blocks a start (2.8)
- P17: cleanup with no stored experiment id stops the running experiments of the drill templates (6.8)
- P18: `failure` is set only in the one write that sets End_Reason `failed` while `endReason` is absent, never changes once set, and maps the caught error name as in 6.9 (6.9, 6.10)
- P19: `begin` succeeds when the load gen invoke throws or no function is configured (3.10, 3.11)
- P20: a `warming` run injects on the first tick at or after 3 s and never earlier (3.1, 3.2)
- P21: an FIS experiment in state `failed` ends the run `failed` with no `failure` (4.8, 6.10)

## Testing Strategy

- **Unit (Vitest, a dev dependency of `demo-harness/` with a `test` script, tests in `demo-harness/tests/<module>/`):** every scenario file (1.x); store conditions with a fake table; worker `tick` for each phase and end reason with fake AWS clients and a fake clock, including `INSUFFICIENT_DATA` while `recovering` → `done` and a `recovering` run ending at 240 s while the page alarm is still `ALARM`; `begin` with a throwing or absent load gen invoke; `inject` rethrowing an access error from `StartExperiment` with `name` `FaultStartDenied` and any other start error with `name` `FaultStartFailed` (the test checks `name`); cleanup mapping the three error names (and a missing one) to the `failure` codes, and never writing `failure` after `ended`, nor after `failed` from FIS state `failed` (a run already `failed` that later goes through cleanup still has no `failure`); every scenario at 180 s with no FIS chain over PT3M; cleanup with a failure injected in each action, and with no stored experiment id (lists and stops by run id tag); a retried `inject` (one experiment); End fault written between a tick's read and write; an expired lock taken over; start refusals; a `demo` group user starting and ending (9.2).
- **Golden files:** `toRunReply` and each API reply and error compared to `tests/golden/*.json`, shared with the web tests so the wire shape cannot drift. They include a `done`/`failed` run that carries `failure`.
- **State machine:** local tests drive the worker through the four end reasons and the failure path; the ASL file is checked for a catch-all on every task state, and with the TestState API where it supports the state, including the path Begin → first Wait 3 s → Tick.
- **Plugin check:** a test scans the drill sources for imports from `services/` and `web/` (P13); the owner builds the core with the demo folders removed.
- **By hand (owner, deployed):** the checks in the brief "Done when" item 6, through the IAM routes.
