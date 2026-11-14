# Design Document

## Overview

Module M3 Escalation. The design replaces only the body of the `accept` seam in `services/ingest/accept.ts` (see spec `escalation-adapter`, requirement 9) with a call into new engine code. The route, IAM auth, validation, status codes and the `incident_event_received` line stay in the Ingest_Stub. Event fields come only from `contracts/incident-event/v0`; nothing here restates them. Levels are severity 0 to 3 and tiers are on-call positions (tier 1, tier 2), as in the contract README.

Guiding decisions:

- **One serialization point per incident.** Every state-bearing write is a DynamoDB transaction that also checks the incident item. Races between ack, wait end, resolve and parallel steps are then settled by the table, not by timing. Reason: the brief demands exactly one terminal story and no double writes, and a single table is the locked stack.
- **The table is the source of truth, the state machine only waits.** The Workflow holds no incident state beyond its input. Reason: resolve arrives outside the execution and must win from any state.
- **Durable before 202.** The incident is written first, then the execution is started, then `accept` completes. Reason: the adapter's retry with the same `eventId` is the recovery path, so every step is safe to repeat.
- **Light and call are stubs with the final shape.** They write one timeline event and keep the task-token wait, so M4 and M6 replace Lambda bodies, not the state machine.

An infra brief for the table, Lambdas, ack route, roster parameters and outputs follows this spec in `docs/briefs/`. No Terraform is in scope here.

## Architecture

```mermaid
flowchart TD
  A[POST ingest: validate] --> B[accept: engine open / resolve]
  B -->|open, level 2| C[(Table: incident, key, event items)]
  B -->|StartExecution, name = incident id| W
  B -->|resolve| X[close incident, StopExecution]
  subgraph W[Workflow]
    T1[Parallel: light L2 + call tier 1, wait Tier_Wait 1] -->|ack| E1[End]
    T1 -->|timeout / no roster| ME[mark-wait-ended tier 1]
    ME -->|acked or closed| E1
    ME --> T2[Parallel: light L3 + call tier 2, wait Tier_Wait 2]
    T2 -->|ack| E1
    T2 -->|timeout / no roster| MU[mark-wait-ended tier 2] --> E1
  end
  K[Ack API] -->|record ack, SendTaskSuccess| W
```

### Folders under `services/`

| Folder | Role |
| --- | --- |
| `ingest/` | Unchanged HTTP shell. `accept.ts` becomes a thin call into `engine/`. |
| `engine/` | Library, no handler: open and resolve logic, timeline writer, roster reader, table access. Used by ingest and by every handler below. |
| `ack-api/` | Ack API handler. |
| `notify-light/` | Stub light step. Writes `light_set`. M6 replaces the body. |
| `notify-call/` | Stub call step. Writes `call_requested` and stores the task token. M4 replaces the body. |
| `mark-wait-ended/` | One guarded timeline write after a wait ends, for either tier. |
| `state-machine/` | The ASL JSON with `${...}` placeholders. |

Tests live in `services/tests/`, one folder per handler. `engine/` imports nothing from `demo-harness/` or `infra/demo/` and mentions no demo alarm name (9.2). Ingest bundles `engine/`; the other handlers each get their own bundle in `services/dist/`.

## Components and Interfaces

### Open path (1.1 to 1.6, 2.1 to 2.3, 2.6, 2.8, 2.9)

A level 1 open returns before any read or write (1.4). For level 2 the wait configuration is validated first, so a bad value stores nothing (4.7). The incident is then created by one transaction that touches four items: the incident item, the `eventId` item, the dedupKey item and the `opened` timeline event with sequence number 1. The transaction holds three conditions: the `eventId` is unseen, no incident is open for the dedupKey, and the event's `occurredAt` is not earlier than the recorded last resolve time. Reason: one atomic write enforces dedup and the zombie guard together, instead of a read-then-write.

When the transaction is cancelled, the engine reads the reason and decides:

- **Repeated `eventId`, or the dedupKey is open:** load the incident named by the `EVT#` item (for a repeated `eventId`) or by the dedupKey lock (for an open key). If it is not open, drop the event and accept, since a closed incident must never be restarted. If its execution is marked started, change nothing (2.1, 2.2). If not, start the execution and mark it started (2.9). Starting is idempotent: an "already exists" answer from Step Functions counts as success (3.5). Two concurrent opens therefore end with one incident, and both get accepted (2.3).
- **Older than the last resolve:** drop and accept (2.6).
- **Any other cancellation (store error, conflict):** let `accept` fail so ingest answers 500 and the adapter retries (3.2).

A failed StartExecution leaves the incident untouched (3.3). The retry takes the first branch and starts it (3.4). The "started" mark is set after a successful start and is only an optimisation for 2.1; correctness rests on the idempotent start. The incident id is a time-sortable unique token of letters, digits and `-` or `_`, kept far below 80 characters (1.2).

### Resolve path (2.4, 2.5, 2.7, 6.1 to 6.6)

The engine records the last resolve time on the dedupKey item as a monotonic maximum for every resolve it processes, then looks for an open incident. None open: nothing else changes (2.7). A resolve earlier than the open incident's `occurredAt` leaves it open (2.4, 6.6). Otherwise close in ONE transaction, only if the incident is still `open`: write `light_set` at level 0 and `closed` (sequence counter advances by 2), mark the incident `closed` and free the dedupKey lock. Reason: a crash can then never leave a half-closed incident that keeps the lock and blocks later pages. Any concurrent writer holds a stale counter or sees a non-open incident, so its write fails and no `call_requested` or `escalated` can land after `light_set` 0 (6.2, 6.3). A retried resolve that finds `closed` writes nothing (6.5).

Then the light effect for level 0 is applied (see Light effect below) and StopExecution is called. A finished execution makes it a no-op, which is the normal case after an ack or an exhausted escalation, because the Workflow ends there and the incident stays open in the table. The execution ARN is derived from the state machine ARN and the incident id, so it is not stored.

### Light effect

The physical and virtual light change sits behind one function in `engine/`. Both the `notify-light` handler and the close path call it after their timeline write commits; neither writes to IoT itself. Today its body does nothing. M6 replaces that one body (publish level, write shadow), so the engine and the close path stay unchanged. A failure of the effect is logged and does not fail resolve or the Workflow step; the timeline stays the record.

### Timeline writer (7.1 to 7.7)

Every timeline write is one transaction with three parts: advance the incident's sequence counter only if it still holds the expected previous value, put the event item at that sequence number, and put a step marker item. The write carries a condition that the incident is `open`; the close transaction is the one exception that writes two events at once. Reasons:

- **Gapless under parallel writes:** light and call run in parallel. If both read the counter at 4, one commits seq 5 and the other is cancelled, re-reads and takes 6. The counter and the event commit together, so a cancelled write consumes nothing and there is no gap. Cancellations from conflicts are retried a bounded number of times with a short fixed delay; no randomness.
- **Idempotent under retries:** each logical event has a fixed step key (for example "light_set at level 2" or "call_requested for tier 1"). The marker item is created with the event. If a retry finds the marker, it returns the original sequence number and writes nothing (7.7); side data that must follow the attempt, such as the wait token, is stored separately (see Workflow). Lambda retries and Step Functions retries are therefore harmless.
- **Append-only:** event items are only ever put. The incident item and markers may be updated (7.1).

### Workflow (4.1 to 4.8, 8.1, 8.3, 8.4)

Input is the incident id and both Tier_Waits, taken from configuration at `accept` time. Each tier is a Parallel state of the light step and the call step. The call step is a Lambda task with a task-token wait whose timeout is read from the input, so the waits are plain numbers (4.6). The call step reads the roster entry of the tier, writes `call_requested`, then stores the current token in the incident item with a separate conditional update (incident open, matching tier stage). The token store runs on every attempt, also when the step marker already exists and the event write was skipped. Reason: a Step Functions retry issues a new token, and a stale one would make the ack release fail.

Failure and no-ack handling is uniform. A timeout, a missing roster entry and an incident that is no longer open all take the same Catch edge into the guard Lambda of the tier. A thrown Lambda error is not relied on to reach the Catch of a task-token wait; instead the call step calls SendTaskFailure with a named error (for example a missing Roster entry, 8.4; it writes nothing) and returns normally. Reason: one path for "wait ended without an ack" keeps 4.2, 4.4 and 8.4 identical. The TestState tests cover the named-error path as well as timeout.

- **mark-wait-ended** is one handler (bundle `mark-wait-ended.mjs`); the ASL passes the tier as `{"tier": 1}` or `{"tier": 2}`. Reason: both tiers share the same guard, so one handler means one place to test it.
- **Tier 1** (after the tier 1 wait): in one transaction, only if the incident is open, at tier 1 stage and not acked, write `escalated` and set the incident to level 3 and tier 2 stage, clearing the token. It reports `acked`, `closed` or `escalate`. The Workflow ends on the first two (5.5, 5.6, 6.2). Writing `escalated` first and raising the level in the same commit satisfies the order in 4.2.
- **Tier 2** (after the tier 2 wait): same guard, writes `unacknowledged`, sets the exhausted stage. The incident stays open at level 3 until resolve (4.4). No tier 3, no loop (4.8).
- **Light step** at level 3 and the call step for tier 2 run in parallel with no fixed order (4.2).

### Ack API (5.1 to 5.9)

One IAM-authenticated route on the core HTTP API. The body carries the incident id and the Ack_Channel. The API reads the incident item and the roster name for the current tier. It commits one transaction that writes `acked` (tier, name, role, channel) and marks the incident acked, only if the incident is open, not yet acked and either holds a live wait token or is in the exhausted stage. Then, when a token was live, it calls SendTaskSuccess with that token. In the exhausted stage (after `unacknowledged`) the `acked` event names the tier 2 on-call, no token is sent, and the incident stays at level 3 until resolve. The token is never returned (5.2).

The ack is committed before the release. If the release fails, the ack stays recorded and still answers 200. Reason: the guard Lambdas treat a recorded ack as the winner, so the late timeout ends the Workflow without escalating (5.6). A "task already finished" error from Step Functions is treated as released.

| Case | Status | Body `result` |
| --- | --- | --- |
| First ack recorded (live wait, or exhausted stage as tier 2) | 200 | `acked`, with tier and channel |
| Incident already acked (open or closed) | 200 | `already_acked`, with the first tier and channel |
| Closed never acked, or between `escalated` and the tier 2 `call_requested` | 409 | `not_waiting` |
| Unknown incident id | 404 | `not_found` |
| Missing id or channel not `web`/`phone` | 400 | `bad_request` |
| Caller not IAM-signed | 403 | API Gateway default |
| Store or Step Functions failure before commit | 500 | `internal_error` |

"Already acked" is a 200 because an idempotent retry is a success for the caller and the body still tells the truth (5.4, 5.7). Two simultaneous acks race on the same condition; the loser re-reads and answers `already_acked`.

#### Late tier 1 phone ack after escalation

The request carries no tier, so the API derives it from the current wait (5.1). After `escalated` and before the tier 2 `call_requested` there is no live wait, so a late ack from the still-ringing primary gets 409 `not_waiting`. Once the tier 2 wait is live, a late primary ack is recorded as a tier 2 ack, which can misattribute it. The M4 contact flow should therefore treat 409 as "too late, tell the caller and hang up", treat 200 `already_acked` as success, and not assume the recorded tier equals the tier it called. See open question 4.

## Data Models

One table, on-demand. Partition key `pk`, sort key `sk`, both strings. Incident ids, `KEY#`, `EVT#` and `ROSTER` partitions cannot collide because an incident id never contains `#`. No index is needed; the golden-path script finds the incident id on the dedupKey item. TTL and capacity go in the infra brief.

| Item | `pk` | `sk` | Holds |
| --- | --- | --- | --- |
| Incident | incident id | `INCIDENT` | status (`open`, `closed`), current level, tier stage (`tier1`, `tier2`, `exhausted`), sequence counter, started mark, live wait token, ack record, source `eventId`, `dedupKey`, `occurredAt`, `summary` |
| Timeline event | incident id | `E#` + zero-padded sequence number | one Timeline_Event (shape below) |
| Step marker | incident id | `S#` + step key | the sequence number it produced |
| dedupKey lock | `KEY#` + dedupKey | `STATE` | open incident id, its `occurredAt` as epoch milliseconds, latest incident id, last resolve time as epoch milliseconds |
| `eventId` guard | `EVT#` + `eventId` | `SEEN` | incident id, `expiresAt` (the only item with one) |
| Roster entry | `ROSTER` | `TIER#1`, `TIER#2` | name, role, tier, name of the SSM parameter that holds the phone number |

Decisions:

- **Lock and last-resolve live on one item.** The open guard checks both with a single condition, so the zombie guard is atomic with the lock. Reading the lock item is also how resolve finds the open incident.
- **Times compare as epoch milliseconds.** RFC 3339 strings with differing fractional digits do not sort correctly as text. The contract guarantees a `Z` suffix, so conversion is exact.
- **A resolve for an open incident always has a time at or after the stored last resolve**, because the open was admitted only if it was not older. The close transaction can therefore set the value directly.
- **The roster stores a parameter name, never a number.** The stub reads no secret (8.3). Keys are fixed by tier, so a missing item is simply no entry (8.4).
- **Only `EVT#` items expire.** The table TTL attribute is `expiresAt`, set to write time + 30 days on `EVT#` items and on no other item; incident, timeline event, step marker, `KEY#` and `ROSTER` items never expire. Reason: timeline events are append-only (7.1) so nothing may update them after close, an open incident must never expire under its dedupKey lock, and no batching step is needed in ingest.
- **Query by sort-key prefix `E#`** returns the timeline in order; markers use another prefix so they never appear in it.

### Proposed Timeline_Event shape (for the owner to promote to `contracts/timeline-event`)

Common fields on every event: `incidentId`, `seq` (starts at 1, gap-free), `type`, `at` (UTC, set by the engine when written). Type-specific fields:

| `type` | Extra fields |
| --- | --- |
| `opened` | `sourceOccurredAt` (the incident event's `occurredAt`, so MTTA and MTTR need only the timeline) |
| `light_set` | `lightLevel` (0 to 3) |
| `call_requested` | `tier`, `name`, `role` |
| `acked` | `tier`, `name`, `role`, `channel` (`web` or `phone`) |
| `escalated` | `tier` (the tier whose wait ended) |
| `unacknowledged` | `tier` |
| `closed` | `sourceOccurredAt` |

Never present: phone numbers, `summary`, `details`. The key name `lightLevel` avoids a clash with the log `level` key. Status-line templates in `web/` are one per type (spec `control-room-ui`).

### Configuration

| Variable | Used by | Meaning |
| --- | --- | --- |
| `TABLE_NAME` | ingest, every handler | the single table |
| `STATE_MACHINE_ARN` | ingest | target of StartExecution and StopExecution |
| `TIER1_WAIT_SECONDS` | ingest | tier 1 Tier_Wait, positive whole number |
| `TIER2_WAIT_SECONDS` | ingest | tier 2 Tier_Wait, positive whole number |

Ingest reads these (adapter requirement 10.1 is amended accordingly). The call step reads no phone number and no Connect value in M3.

### ASL placeholders

| Placeholder | Used by |
| --- | --- |
| `${NotifyLightFunctionArn}` | light branch of both tiers |
| `${NotifyCallFunctionArn}` | call branch of both tiers (task-token wait) |
| `${MarkWaitEndedFunctionArn}` | after either tier's wait ends, with the tier as input |

### Log `msg` catalogue

The seven `escalation-adapter` 10.6 values are unchanged. New values, all free of PII, `summary` and `details`, carrying `eventId` or `incidentId`, and never using the key `level`:

| `msg` | Severity | When |
| --- | --- | --- |
| `incident_opened` | log | incident created |
| `incident_execution_started` | log | execution started (first or recovered) |
| `incident_duplicate_dropped` | log | open for an already open key or repeated `eventId` |
| `incident_level1_ignored` | log | level 1 open, nothing done |
| `incident_late_open_ignored` | log | open older than last resolve |
| `resolve_ignored` | log | late resolve, or none open |
| `incident_escalated` | log | `escalated` written |
| `incident_unacknowledged` | log | `unacknowledged` written |
| `incident_closed` | log | `closed` written |
| `ack_recorded` | log | first ack committed |
| `ack_rejected` | warn | carries the answer code only |
| `light_set_stub`, `call_requested_stub` | log | stub steps wrote their event |
| `timeline_write_retry` | warn | conflict retry |
| `engine_step_failed` | error | names the failed step only (adapter 10.8) |

## Correctness Properties

Properties run against the engine and handlers with an in-memory table model that supports transactions, conditions, conflict injection and fault injection. Wait timing is covered by the TestState tests, not here.

### Property 1: One incident per key

For any sequence of open and resolve events with repeated `eventId`s and `dedupKey`s, each key has at most one open incident and each incident at most one execution

**Validates: Requirements 1.1, 2.1, 2.2, 2.3, 2.8**

### Property 2: Ordering guards

For any delivery order of the same open and resolve events, an open older than the recorded last resolve never creates an incident and a resolve older than the open's `occurredAt` never closes it

**Validates: Requirements 2.4, 2.5, 2.6, 2.7, 6.6**

### Property 3: Retry after partial failure

For any single failure injected at any write or start step of `accept`, followed by a retry of the same event, there is exactly one incident and one execution

**Validates: Requirements 2.9, 3.2, 3.3, 3.4, 3.5**

### Property 4: Gapless sequence

For any interleaving of parallel writers, conflicts and retried writes, the sequence numbers of an incident are 1 to n with no gap, in write order, with one item per step key and no existing event item changed

**Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.7**

### Property 5: Single outcome

For any interleaving of ack, wait end and resolve on one incident, exactly one outcome is recorded per wait (an ack after `unacknowledged` is recorded once and releases no wait), the incident ends with `light_set` 0 then `closed` as its last item once resolved, and no `call_requested` or `escalated` follows

**Validates: Requirements 5.5, 5.6, 5.7, 6.1, 6.2, 6.3, 6.5, 7.5**

### Property 6: Branch timelines

For any branch (ack at tier 1, ack at tier 2, no ack) and any roster with or without each entry, the timeline types follow that branch and the level never decreases until closed

**Validates: Requirements 1.3, 4.2, 4.4, 4.5, 4.8, 8.4**

### Property 7: Ack idempotence

For any ack request after the first on an acked incident, including one acked after `unacknowledged`, the answer is `already_acked` with the first tier and channel and no event is written

**Validates: Requirements 5.4, 5.7**

### Property 8: Input validation

For any Tier_Wait value that is not a positive whole number, or any ack request with a bad channel or no id, nothing is written and no execution starts, and any valid wait is applied exactly as configured

**Validates: Requirements 4.6, 4.7, 5.8**

### Property 9: No phone data

For any roster and any run, no item, log line, Workflow input or API response contains phone-number-like data

**Validates: Requirements 8.2, 9.4**


## Error Handling

- **Store conflicts:** retried a bounded number of times with a short fixed delay, then the step fails. In `accept` that is a 500 and an adapter retry; in a handler the Step Functions retry takes over for service errors only.
- **StartExecution failure:** incident kept, `accept` fails, retry recovers (3.2, 3.3).
- **Named workflow errors** (timeout, no roster entry, incident not open) are caught and routed to the guard Lambda, never left unhandled (8.4).
- **Release failure after a recorded ack:** logged, ack answers 200, the guard Lambda ends the Workflow (see Ack API).
- **A resolve that never arrives:** the incident stays open and its dedupKey stays locked, so later pages for that key are dropped as duplicates. Recovery is a redrive of the adapter's on-failure queue, or a manual resolve event posted to ingest with the same dedupKey. There is no auto-close timer.
- **Unexpected exceptions** write one `engine_step_failed` line that names the step, with no payload.

## Testing Strategy

- Property tests (Vitest with fast-check, at least 100 runs each, tagged `Feature: escalation-engine, Property N`) cover P1 to P9 on the in-memory table model.
- Example tests cover level 1, the three valid CloudWatch-style examples through `accept`, the Ack API status table, each resolve-from-state case, and the stored incident fields (1.4, 1.6, 5.x, 6.1).
- The Step Functions TestState API runs the ASL for ack at tier 1, ack at tier 2 and no ack, with a short wait taken from input (4.1, 4.3, 9.1). These tests live behind `npm run test:sfn`, excluded from `npm test`; CI runs them with its credentials and the owner runs them with their profile. Reason: a silent skip without credentials would hide missing coverage.
- A static scan covers core independence and the repo guard; a no-PII scan covers the written items.
- Table, IAM and the ack route are infra; they are checked by `scripts/golden-path`, not by unit tests.

## Open Questions

1. Ack timeout per tier. Proposal: 30 s for each tier in dev and the golden-path script, a longer demo value later through configuration.
2. Browser caller of the Ack API. Proposal: IAM only now, the web button waits until Cognito arrives with M7.
3. Timeline contract. Confirm that the shape above is promoted to `contracts/timeline-event` after approval.
4. Late tier 1 phone ack after escalation: keep attribution to the current wait (this design), or add an optional tier hint to the ack request (requires a change to requirement 5.1).
