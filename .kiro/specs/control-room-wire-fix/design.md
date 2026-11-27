# Control Room Wire Fix Bugfix Design

## Overview

The web reads JSON shapes that the deployed `web-read` and `web-context` handlers do not send, and it casts replies without checking them. Input: `docs/briefs/m7-control-room-wire-fix.md`. Requirement IDs without a prefix refer to `bugfix.md` (1.x defect, 2.x expected, 3.x unchanged). IDs of other specs are cited as `control-room-ui N.N` and `escalation-engine N.N`; those specs are not edited.

The fix has three parts:

- **The web adapts to the wire (B1, B2, B3).** One wire module in `web/src/data/live/` checks each reply and maps it to the screen-facing type. A reply of the wrong shape becomes a `server` DataError.
- **`details` is stored and returned (B4).** The engine open path stores the opening `details`, capped by size. `web-read` returns it in the one-incident reply only.
- **Golden replies (2.13).** Handler tests write their replies for fixed inputs to checked-in JSON files. Web tests feed the same files through the live source. A rename on either side then fails a test.

Decisions that apply to all parts:

- **The handlers keep their replies.** Reason: they are deployed and pinned by `control-room-ui` P1, P5 and P10, and the web already has one module that touches the network (`control-room-ui` 18.2, design "Data_Source seam"). The single reply change is `details` in the one-incident reply (2.10).
- **No new dependency.** The guards are written by hand. Reason: four reply shapes do not justify a schema library in the bundle.
- **Nothing in `infra/` or `contracts/` changes** (3.9). `details` is an extra attribute on an existing item and needs no new resource or permission.

## Glossary

- **Bug_Condition (C)**: the replies and open events that trigger a defect in 1.1 to 1.10, formalised below.
- **Property (P)**: the behaviour required for those inputs (2.x).
- **Preservation**: the behaviour in 3.x that must not change.
- **Wire reply**: the JSON body a handler sends, as written by the handler code today.
- **Screen-facing type**: the types in `web/src/data/data-source.ts` that screens and the fixture use.
- **Wire module**: the new file `web/src/data/live/wire.ts` that holds the guard and the mapper of each read route.
- **Golden file**: a checked-in JSON wire reply under `services/tests/golden/`, produced by a handler test for a fixed input.
- **Details budget**: 16384 bytes. The size of `details` is the UTF-8 byte length of its JSON text; `details` is dropped when the size is greater than 16384. The log field `bytes` is that size.

## Bug Details

### Bug Condition

The bug shows in three situations. The web receives a Review or Context reply, whose names and units differ from the screen-facing types (1.1 to 1.5). The web receives any reply whose shape is wrong, which is cast and reaches a screen (1.6). An incident opens from an event with `details`, which is never stored or returned (1.7 to 1.9).

**Formal Specification:**
```
FUNCTION isBugCondition(X)
  INPUT: X = a read reply (route, body) or an open Incident_Event
  OUTPUT: boolean

  RETURN (X.route = review AND X.body is a wire review reply)
      OR (X.route = context AND X.body is a wire context reply)
      OR (X is a read reply AND X.body does not have the wire shape of X.route)
      OR (X.route = incident AND X.body.details is present AND not a plain object)
      OR (X is an open Incident_Event AND X.details is present)
END FUNCTION
```

```
FUNCTION expectedBehavior(result)
  RETURN (result is a screen-facing value with seconds, ISO times, `at`, `from`/`to`,
          absent where the wire has null, `details` absent when not a plain object)
      OR (result is a `server` DataError AND nothing threw)
      OR (incident item holds details within the budget, or no details and, once the incident is created, one drop log line)
END FUNCTION
```

### Examples

- Review with two closed incidents: the web reads `review.items.length` on `undefined` and the screen throws (1.1). Expected: two items.
- An item with `metrics.mttaMs = 90000`: the web shows nothing for MTTA (1.2). Expected: `mttaSeconds = 90`. With `mttaMs = null`: "no ack" (control-room-ui 15.3).
- `averages = { mttaMs: null, mttrMs: 120000 }`: expected average MTTA absent and average MTTR 120 s (1.3).
- A log line `{ time, message, group }`: the web reads `line.at`, which is undefined, so the time is blank or "Invalid Date" (1.4). Expected: `at` equals `time`; `group` is dropped.
- A CloudTrail event with `time = ""`: expected `at = ""`, which the time formatter already shows as empty text (2.4).
- `fetchedAt = 1795000000000`: expected the ISO string of that instant (1.5).
- A body `{ "incidents": "x" }` on the review route: today it reaches the screen. Expected: `server` error, the screen keeps its data and offers retry (1.6).
- An open event with `details` of 2 KB: expected stored and shown collapsed (1.7, 1.8). With `details` of 20 KB: expected the incident opens without `details` and logs one drop line. A duplicate or late open with the same 20 KB `details` creates nothing and logs no drop line (1.9).
- A one-incident reply with `details` as an array, a string or `null`: today it is cast and the panel can throw (1.10). Expected: `details` absent, panel hidden, no error (2.14).

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- The Data_Source interface, screen-facing types and fixture data (3.1), except optional `ContextReply.window` (Open questions 1). Screens and fixture-based component tests are not changed.
- Only `web/src/data/live/` uses `fetch` and the Socket (3.2).
- A failed read keeps shown data and offers retry (3.3); a wrong-shape reply now follows this path too.
- The WebSocket envelope, `parse-message.ts` and the Timeline_Event shape (3.4).
- The ack reply mapping in `live-source.ts` (3.5).
- Handler routes, fields and existing log `msg` values; the list and review replies stay without `details` (3.6).
- The engine never reads or branches on `details` (3.7); the open transaction keeps its four items and three conditions (`escalation-engine` design "Components and Interfaces", open path).
- `config.json` keys (3.8); `infra/` and `contracts/` (3.9).

**Scope:**
All inputs where C does not hold are unaffected. This includes:
- List and one-incident replies of the right shape, which already match the screen types; they now pass a guard and map to an equal value.
- Open events without `details`, resolve events, acks, wait ends and every Step Functions path.
- Socket messages and ack replies.

## Hypothesized Root Cause

1. **Types written twice.** The web types and the handlers were both written from the `control-room-ui` design text. The design named fields loosely ("`fetchedAt`, `window`") and never fixed names or units, so each side chose its own.
2. **Fixture built from the web's own types.** The fixture source and every web test produce values of the screen-facing type, so a wire mismatch can never fail a web test.
3. **Unchecked cast.** `read<T>` in `live-source.ts` checks only that the body is an object, then casts it. A wrong shape reaches render and throws inside the screen (1.6).
4. **Whitelist written before `details` existed.** `open.ts` copies a fixed set of event fields, `IncidentItem` has no `details`, and `toIncidentView` in `services/web-read/handler.ts` is shared by all three routes, so adding a field there would also leak it into list and review (1.7, 1.8).

## Correctness Properties

Property 1: Bug Condition - Wire replies map to the screen types

_For any_ well-formed wire review or context reply, the live source SHALL return the screen-facing value with milliseconds divided by 1000, `null` metrics and averages absent, `time` copied to `at`, `group` dropped, `fetchedAt` as the ISO string of the same instant, `start`/`end` as `from`/`to`, and `logs` absent when the wire has none.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6**

Property 2: Bug Condition - Wrong shapes are server errors

_For any_ reply body that is not JSON, not an object, misses a required list, or holds a value of the wrong type, the live source SHALL return a `server` DataError and SHALL NOT throw.

**Validates: Requirements 2.7, 3.3**

Property 3: Bug Condition - Details stored within the budget

_For any_ open Incident_Event, including `details` of 16383, 16384 and 16385 bytes, the new incident item SHALL hold `details` equal to the event's `details` when it is present and its size is at most 16384 bytes, and no `details` otherwise; the incident SHALL open in every case; exactly one drop log line SHALL be written per created incident whose `details` exceeds the budget, and none for a duplicate, late or retried open.

**Validates: Requirements 2.8, 2.9**

Property 4: Bug Condition - Details only in the one-incident reply

_For any_ incident item, the one-incident reply SHALL carry `details` exactly when the item has it, and the list and review replies SHALL never carry it; no other field outside the `control-room-ui` P5 whitelist SHALL appear.

**Validates: Requirements 2.10, 2.11, 3.6**

Property 5: Preservation - Right-shaped list and incident replies

_For any_ well-formed list or one-incident wire reply, the live source SHALL return a value equal to today's cast result for the fields of the screen-facing type, except that a `details` which is not a plain object (array, string, null) SHALL be absent and SHALL NOT cause a `server` DataError; timeline events SHALL pass the same event check as the Socket parser.

**Validates: Requirements 2.14, 3.1, 3.4**

Property 6: Preservation - Engine paths unchanged

_For any_ open event without `details`, and any resolve event with or without `details`, the engine SHALL write the same items as before the fix and SHALL NOT store resolve `details`.

**Validates: Requirements 2.12, 3.7**

## Fix Implementation

### Changes Required

**File**: `web/src/data/live/wire.ts` (new)

**Function**: one guard and one mapper per read route: list, incident, context, review.

**Specific Changes**:
1. **Placement.** The guards and mappers sit in one new file next to `live-source.ts`. Reason: the live folder is the only network module (3.2), and one file keeps every wire name in one place. The wire types in this file are private to the folder; screens never import them.
2. **Guard, then map.** Each route first checks the wire shape (required fields, value types, nullable metrics), then builds the screen-facing value field by field. Reason: building from permitted fields, like the context redaction of `control-room-ui` design "Context", drops wire-only fields such as `group` and any field a handler adds later.
3. **Units and names.** Milliseconds are divided by 1000 without rounding; the duration formatter is the one rounding point. `null` becomes absent, so the existing "no ack" path of the Review screen applies (control-room-ui 15.3). `fetchedAt` becomes an ISO string. `window.start`/`end` become `from`/`to`.
4. **Unknown CloudTrail time.** The empty string is copied as is. Reason: `formatTime` in `web/src/text/ui-text.ts` already returns an unparsable value unchanged, so the line shows no time and never "Invalid Date"; no screen change is needed.
5. **Timeline events.** The incident guard reuses the event check of `parse-message.ts`, exported from that file. Reason: REST and push events then pass the same check, as the handlers share one projection (control-room-ui design "Read API").
6. **Non-object `details`.** When the one-incident reply has `details` present but not a plain object (array, string, null), the incident guard drops it: the field is absent and the panel stays hidden (control-room-ui 14.7). It is not a `server` DataError (2.14). Reason: `details` is display-only, so a bad value must not hide the incident and its timeline (1.10).
7. **Other-account reply.** The wire reply for control-room-ui 6.6 has `incidentId`, `fetchedAt` and `skipped` but no `window`. The mapper leaves `window` absent, and `window` becomes optional in `ContextReply`. Reason: no screen reads `window`, and inventing a window would show false data. This is the only change to a screen-facing type; see Open questions 1.

**File**: `web/src/data/live/live-source.ts`

**Function**: `read`

**Specific Changes**:
1. **Decode instead of cast.** `read` takes the route's decoder from the wire module. A non-JSON body, a non-object or a failed guard returns `server` (2.7). Network and status handling stay as they are. The ack path is not touched (3.5).

**File**: `services/engine/open.ts`, `services/engine/table.ts`

**Function**: the incident put of the open transaction; `IncidentItem`

**Specific Changes**:
1. **Store `details` as received.** The incident put copies `details` from the opening event when present (2.8). `IncidentItem` gains an optional `details` field. This amends `escalation-engine` 1.6 and its Data Models "Incident item", and `control-room-ui` 19.1, by ID. Nothing in the engine reads it (3.7).
2. **Details budget: 16384 bytes, decided before the transaction, logged after it.** The size is the UTF-8 byte length of the JSON text of `details`; `details` is dropped when the size is greater than 16384, so 16384 is kept and 16385 is dropped. Before the transaction, the open path leaves `details` out of the incident put when it is over the budget. After the transaction has created the incident, it logs `incident_details_dropped` (warn, with `incidentId` and `bytes`, the size above, never the content) next to `incident_opened` (2.9). The budget is a code constant in `open.ts`, not config. Reasons:
   - The ingest cap is 256 KB (`MAX_BODY_BYTES` in `services/ingest/body.ts`), so a budget near the DynamoDB item limit could never trigger.
   - The by-time GSI projects ALL attributes (`infra/core/dynamodb.tf`), so stored `details` is copied into the index.
   - The stream carries the whole item (NEW_IMAGE) on every update of the incident.
   - With a large `details`, list pages (control-room-ui 3.8, 3.10) would hold only a few incidents.
   - Every other incident attribute is bounded (summary ≤ 140 characters by the contract, ids, `source`), so 16 KB is far below the 400 KB item limit. Serialized-JSON size approximates the DynamoDB attribute size, and the margin covers the difference.
   - A check before the write keeps the four-item transaction and its conditions unchanged; catching a size failure after the fact would mean a second transaction and a second race with a concurrent open.
3. **Ordering.** The size decision runs after the level 1 early return and the wait-configuration check, and before the transaction; the log is written only after the transaction succeeded. Reasons: a level 1 event stores nothing (escalation-engine 1.4), so it must not log a drop; a duplicate, a late event and a cancelled transaction create no incident, so an earlier log would name an `incidentId` that never exists; and `open.ts` throws on a cancelled transaction and the adapter retries, so such a log would repeat on every retry.
4. **Resolve events.** `resolve.ts` is not changed and never writes `details` (2.12). Reason: the incident shows the opening `details` only, and the resolve path only updates the incident and appends a `closed` event (append-only timeline).

**File**: `services/web-read/handler.ts`

**Function**: the one-incident route

**Specific Changes**:
1. **Details in one reply only.** The one-incident route adds `details` to the shared incident view when the item has it (2.10). `toIncidentView` itself stays as it is, so list and review never carry it. Reason: the list and review stay small, and the brief limits the change to the one-incident reply. `control-room-ui` P5 is amended: the one-incident whitelist also allows `details`.

**File**: `services/tests/golden/` (new folder) and the handler tests in `services/tests/web-read/` and `services/tests/web-context/`

**Specific Changes**:
1. **Golden files.** Location: `services/tests/golden/`, a shared data folder like `services/tests/support/`. Names:
   - `web-read-list.json`: open list with one incident with a level and one without.
   - `web-read-incident.json`: one incident with `details` and a full timeline.
   - `web-read-review.json`: one acked closed incident and one never acked, with averages.
   - `web-read-review-empty.json`: no closed incidents, averages `null`.
   - `web-context-ok.json`: logs and CloudTrail, one CloudTrail event with an unknown time.
   - `web-context-no-logs.json`: no logs section.
   - `web-context-other-account.json`: `skipped` only.
   - `web-context-throttled.json`: CloudTrail `throttled`, logs `ok`.
2. **How they are written.** Each handler test runs the handler on a fixed input (fake table, fake context AWS clients, fixed clock and ids) and compares the pretty-printed reply body with its file through Vitest file snapshots. A difference fails the test; a deliberate change is written with `vitest -u` and shows in review as a JSON diff. Reason: the file is then always the real handler output, never hand-edited.
3. **How the web reads them.** Web tests read the files from the repo path with `fs` and serve them through a fake `fetch` into the real live source. Reason: no bundler import across packages, and the test covers the decode path end to end.

## Log `msg` catalogue

All existing values stay (control-room-ui 19.4). One new value:

| `msg` | Severity | When |
| --- | --- | --- |
| `incident_details_dropped` | warn | the open transaction created the incident and `details` of the opening event exceeded the details budget; carries `incidentId` and `bytes` only |

## Testing Strategy

### Validation Approach

Golden tests for the list, review and context replies are written first; they pass on unfixed handlers because they capture today's replies. `web-read-incident.json` is the exception: it contains `details`, which unfixed `web-read` never returns, so it is (re)written with `vitest -u` in the B4 task after the `web-read` change. The exploratory web tests use the other golden files on unfixed code to confirm the counterexamples. After the fix, all tests run.

### Exploratory Bug Condition Checking

**Goal**: Show the defects on unfixed code and confirm root causes 1 to 4.

**Test Plan**: Feed each golden file through the unfixed live source and render the Review and Incident screens with it; open an incident with `details` through the unfixed engine.

**Test Cases**:
1. **Review golden**: `items` is undefined and the Review screen throws (will fail on unfixed code).
2. **Context golden**: log and CloudTrail `at` are undefined; `fetchedAt` is a number (will fail on unfixed code).
3. **Wrong shape**: `{ "incidents": "x" }` on review returns `ok: true` (will fail on unfixed code).
4. **Details**: the incident item and one-incident reply have no `details` (will fail on unfixed code).

**Expected Counterexamples**:
- Undefined fields where the web names differ from the wire names; numbers where strings are expected.
- Possible causes: root causes 1 to 4.

### Fix Checking

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) DO
  result := fixedSystem(X)
  ASSERT expectedBehavior(result)
END FOR
```

### Preservation Checking

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT originalSystem(X) = fixedSystem(X)
END FOR
```

**Testing Approach**: Property-based tests generate wire replies and open events, because field and null combinations are many and hand-picked cases miss some.

**Test Plan**: Observe list and incident decoding, open without `details` and resolve on unfixed code, then pin them.

**Test Cases**:
1. **List and incident preservation**: decoded value equals the input for the screen fields.
2. **Open preservation**: items written without `details` equal today's items.
3. **Resolve preservation**: a resolve with `details` writes the same items as one without.

### Unit Tests

- Web: each golden file through the live source gives the expected mapped value; wrong shapes give `server`; a one-incident reply with `details` as array, string or null gives the incident without `details` and no error.
- Services: each golden file equals its handler output; open with, without and with oversized `details`; drop log line after the create; oversized `details` on a duplicate event writes no drop line.
- All existing `web/` and `services/` tests pass unchanged, except the P5 whitelist test amended for `details`.

### Property-Based Tests

- Generated review and context wire replies map per Property 1; generated malformed bodies per Property 2 (fast-check, 100 runs).
- Generated `details` sizes around the budget, with 16383, 16384 and 16385 bytes always included, and multi-byte text, per Property 3; generated incident items per Property 4.
- Generated list and incident replies, with and without non-object `details`, per Property 5; generated open and resolve events per Property 6.

### Integration Tests

- Component: the Review screen renders the mapped review golden; the Incident screen renders the mapped context golden with no "Invalid Date" and shows `details` from the incident golden.
- By hand (owner, real backend): the checks of the brief "Done when" 5 after `scripts/golden-path.sh`.

## Open questions

1. **Optional `window`:** the other-account reply has no `window`, so this design makes `ContextReply.window` optional, the one change to a screen-facing type (Fix Implementation, change 7). The alternative is a handler change that adds `window` to that reply. Default: optional `window`.
