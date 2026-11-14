# Design Document

## Overview

M2 Detection (code side) is two Lambda handlers and one build under `services/`:

- `cloudwatch-adapter` turns one CloudWatch alarm state change into at most one incident event, validates it, signs it with SigV4 and POSTs it to `INGEST_URL`.
- `ingest` is a stub behind `POST /v0/incident-events`. It validates the body against the same schema, calls an `accept` seam, and logs one line per accepted event. The behaviour and configuration of `accept` belong to spec `escalation-engine`.
- The build writes one self-contained bundle per handler into `services/dist/`.

Decisions that hold everywhere, with reasons:

- **The contract is the only event shape.** Types are imported type-only from `contracts/incident-event/v0/types.ts`, and the schema is compiled from `contracts/incident-event/v0/schema.json`. Services declare no local event type, so no field can be invented (see `.kiro/steering/product.md`).
- **The mapper is a pure function.** No I/O, no clock, no randomness. A redelivery then yields a byte-identical event, and tests need no AWS.
- **All I/O is injected.** Signer, `fetch` and delay are passed to the sender, and the sender and validator to the handler. Tests use fakes and never touch the network.
- **A lost page is the worst failure.** Transient failures retry twice in-process and then throw, so Lambda's async retry and the on-failure destination take over. Permanent failures log and return, because a retry cannot fix them.
- **The core never knows the demo.** No file under `services/` names the demo folders or the demo alarm prefix, and none imports from them. A guard test enforces it (10.4).
- **Handler logic is a factory; the Lambda entry only wires.** Importing the logic never needs environment variables. The `INGEST_URL` check lives in the wiring, so it fails at cold start (10.2).
- **One shared validator** serves both handlers, so the adapter and the stub can never disagree about validity.

## Architecture

```mermaid
flowchart LR
    CW[CloudWatch alarm] -->|state change| EB[EventBridge rule]
    EB -->|async invoke| AD[cloudwatch-adapter]
    AD -->|map, validate| AD
    AD -->|SigV4 POST, up to 2 attempts| GW[HTTP API, AWS_IAM]
    GW --> ING[ingest]
    ING -->|validate, accept seam, log| LOGS[(CloudWatch Logs)]
    AD -.->|throw after 2 retryable failures| ASYNC[Lambda async retry, on-failure queue]
```

The adapter and ingest are separate Lambdas with separate roles and log groups. They talk only over HTTPS with SigV4. The adapter holds no state; idempotency is M3's job, using the stable `eventId` and `dedupKey`. Infra needs are in [docs/briefs/m2-escalation-adapter-infra.md](../../../docs/briefs/m2-escalation-adapter-infra.md).

## Components and Interfaces

### Folder decisions

- One folder per handler under `services/` (`cloudwatch-adapter`, `ingest`), each with a single `index.ts` entry that exports `handler`; tests live in `services/tests/<handler>/`. Cross-handler code lives in `services/shared/` (validator, log helper) and holds no handler.
- Cross-cutting tests (static guard, build, optional copy-and-delete) sit at the `services/` root because they span folders.
- Test helpers (console capture, contract example reader, contact-data check, generators, global setup) live in `services/tests/support/`.
- Contract files are imported by relative path. The schema JSON is a normal import, so the bundler inlines it and the deployed bundle reads nothing from disk.

### Mapper

The mapper takes untrusted `unknown` input and returns either an incident event or a skip reason. It reads fields through defensive readers, so malformed input cannot throw. Reason: the input is outside our control, and a thrown error would trigger a pointless Lambda retry.

Checks run in a fixed order, and the first failure wins: wrong source, wrong detail type, missing id, missing alarm identifier, missing detail, then state, then timestamp, then summary. Identity checks run before the state check on purpose: an event with no id cannot be logged or deduplicated, so it is an error even when the state would be skipped (4.2).

Field mapping:

- `eventId` is the source event `id`; `dedupKey` and `source.ref` are the first alarm identifier in `resources`; `source.kind` is the cloudwatch alarm kind. All are copied unchanged (4.1). Open and resolve share the same `dedupKey` so the core can match them (2.2).
- `ALARM` gives an open event at level 2, never level 1; `OK` gives a resolve event with no level (1.1, 2.1). The previous state is never used to filter.
- `details` holds only alarm name, region and reason, each only when a non-empty string; with none, it is an empty object (6.4, 6.5). Nothing else is copied, so no configuration, reason data or other ARNs leak into the UI.
- Absent or non-string state is a skip with `alarm_state_ignored`, not an error (3.2); a missing `detail` object is malformed (4.2).

A second pure helper reports whether `occurredAt` came from the state timestamp or from the event time. Reason: the timestamp-fallback warning needs one extra fact, and widening the mapper return type would depart from the brief in `docs/briefs/m2-escalation-adapter.md`. Both share one internal function so they cannot drift.

### Timestamp

The state timestamp is normalized to UTC with a `Z` suffix and millisecond precision, accepting numeric offsets with or without a colon (5.1). Decisions:

- Only strings that look like a full date-time with an explicit offset are accepted. Reason: parsing an offset-less string would use the Lambda's local zone and make output depend on the environment.
- Years outside 0000 to 9999 count as unparseable, because the contract rejects them.
- The fallback is the event `time`, never the clock, so a retried invocation gives the same value (5.2). Both unusable is an error with no request (5.3).

### Summary cleaning

Control characters become spaces, angle brackets are removed, whitespace is collapsed and trimmed, and the text is cut to 140 code points (6.1). Decisions:

- The cut is by code point, not UTF-16 unit. Reason: the schema counts code points, so the cut and the contract agree, no surrogate pair is split, and emoji text loses no room.
- Angle brackets are removed before whitespace collapses, so the result has no double spaces. This also keeps SSML out of the spoken summary.
- Control-character handling covers the C1 block as well as the range the contract forbids (see Open Questions).
- The summary comes from the description, falling back to the alarm name; both empty is an error with no request (6.2, 6.3). Open and resolve use the same rule.
- `reason` is cut to 500 UTF-16 units and never ends in half a surrogate pair (6.6). Reason: this is the only reading under which "500 characters or fewer" always holds.

### Validator and redaction

One ajv instance is compiled at load from the imported schema, in strict mode with all errors reported, using the same CommonJS import handling as `contracts/incident-event/v0/schema.test.ts`. A one-of schema reports errors from both branches, so error lists can be long and the ingest response caps them at 50 (9.4).

Error redaction is an **allow-list** of parameter keys that come from the schema (missing property name, allowed values, pattern, limit, type, format, matched branches). Every other key is dropped, including keys a future ajv adds. Reasons: the additional-property parameter carries a name chosen by the sender, which is the one leak path into a 400 response, and an allow-list is checkable by a property test where a deny-list can miss a key (9.6). Messages are truncated to 200 characters as a size guard. Instance paths are safe because the schema forbids extra properties everywhere except `details`, which is never descended into.

### Sender and signer

The sender serializes the event once, so every attempt sends identical bytes (8.6). Per attempt, in order: sign, start the timeout, POST, classify.

- **Fresh signature per attempt** with credentials from the Lambda execution role (7.3). A signing failure sends no request and counts as a retryable failure (7.5).
- **The 5 s timeout starts after signing.** Reason: slow first-time credential resolution must not eat the request budget; the Lambda timeout bounds it instead. The signal covers reading the response body.
- **Redirects are never followed** (7.6). Reason: following one would re-send a signed request to another URL. A 3xx is a permanent rejection.
- **Classification:** 2xx is success; 400, 413, 1xx and 3xx are permanent; every other 4xx (including 401, 403, 404, 408, 429) and all 5xx are retryable (8.1 to 8.4). Reason: 401/403/404 usually mean a short-lived deployment or permission race, and a lost page costs more than one extra request.
- A timeout or abort is reported as `timeout`, any other thrown error as `network_error`. Failure reasons come from a fixed vocabulary, so error text, headers, bodies and credentials never enter a log line.
- The sender writes the retry line; the handler writes the terminal lines (8.2 to 8.4). The sender never throws for a delivery outcome, and uses no wall clock.
- Attempt count, retry delay and timeout are options with the product values as defaults, so tests run fast.

**Region is resolved at sign time**, from the API host when it has the standard form, else from the runtime region variable. Reason: a missing region must be a retryable signing failure (7.5), not a cold-start crash. Credentials come from the default provider chain, created once in the entry. Reason: it is the documented way to read execution-role credentials (7.3); it makes the bundle larger (see Open Questions).

### Adapter handler flow

Map, then log and return on a skip or error, then warn on timestamp fallback, then validate, then send. Outcomes:

- Validation failure logs the safe errors (at most 10) and sends nothing (7.2). Reason: a retry cannot fix an adapter bug.
- Success logs the sent line (8.1); a permanent rejection logs the rejected line with the body cut to 500 characters and returns (8.4); two retryable failures log the failed line and throw an error with a constant message (8.3). Reason: no event content may reach the Lambda error record or the on-failure destination.
- An unexpected mapper exception logs and returns without throwing. Reason: the mapper is deterministic, so a retry repeats it. The cost is a dropped page on a mapper bug.

### Ingest handler flow

Decode the body (base64 when flagged), enforce the 256 KB cap before decoding, validate, then call `accept`, then log, then answer (9.1 to 9.5).

- Size is checked from the encoded length before decoding, and invalid UTF-8 counts as not JSON. A body that parses to a non-object fails validation with a 400.
- The `incident_event_received` line is built from named fields, never from the event, and is written after `accept` completes (9.8). A resolve carries no level key.
- A throwing `accept` gives 500 with a generic body and no received line (9.7). Every response, including 500, sets the JSON content type (9.9).
- No response or log carries the request body, `summary` or `details` (9.6, 10.3).

### Build

The build bundles each handler with all dependencies inside, for Node 22 as ESM, with a require shim for CommonJS dependencies (ajv, parts of the AWS SDK). Decisions:

- Each handler builds independently; a failure for one is named on standard error, its stale bundle is deleted so an outdated file never looks current, and the exit status is non-zero while the other handler still builds.
- Output is written to a temporary name and renamed, so a crash leaves no partial bundle.
- Output is deterministic: no minifier, timestamps or absolute paths, pinned toolchain, committed lockfile.
- The build writes only into `services/dist/`, and the build function is exported so it can be tested against a broken entry.
- Strict TypeScript with verbatim module syntax, so importing a type without the type-only form is a compile error. Versions live in `services/package.json`.

### Log catalogue

One JSON object per line, `msg` first, severity by console method only. `null` is the absent marker. Messages marked Fixed are counted by `scripts/golden-path` (10.6); the rest are proposed (see Open Questions). No line carries `summary`, `details`, signed headers, credentials, the request body or the full alarm event (10.8). The `level` key appears only in `incident_event_received` (10.5).

| `msg` | Console | Keys besides `msg` | Writer | Status |
| --- | --- | --- | --- | --- |
| `incident_event_received` | log | `eventId`, `action`, `dedupKey`, and `level` on open only | ingest | Fixed |
| `incident_event_invalid` | warn | `reason` (`not_json`, `bad_base64`, `too_large`, `schema`), `errorCount` | ingest | Fixed msg |
| `incident_event_accept_failed` | error | `eventId`, `errorName` | ingest | Proposed |
| `incident_event_unhandled` | error | `eventId` or `null`, `step`, `errorName` | both | Proposed |
| `incident_event_sent` | log | `eventId`, `action`, `dedupKey`, `status` | adapter | Fixed |
| `incident_event_rejected` | error | `eventId`, `status`, `body` (max 500 chars) | adapter | Fixed |
| `incident_event_retry` | warn | `eventId`, `attempt`, `reason` | sender | Fixed |
| `incident_event_failed` | error | `eventId`, `attempt`, `reason` | adapter | Fixed |
| `alarm_state_ignored` | log | `eventId`, `alarmName`, `state`, `previousState` | adapter | Fixed |
| `incident_event_timestamp_fallback` | warn | `eventId`, `fallback` | adapter | Proposed |
| `incident_event_malformed` | error | `eventId` or `null`, `reason` | adapter | Proposed |
| `incident_event_timestamp_unparseable` | error | `eventId` | adapter | Proposed |
| `incident_event_summary_empty` | error | `eventId` | adapter | Proposed |
| `incident_event_schema_invalid` | error | `eventId`, `errors` (max 10) | adapter | Proposed |

Value rules: `alarmName`, `state` and `previousState` are strings cut to 256 characters or `null`. `attempt` is 1 or 2. `reason` in retry and failed lines is one of `http_<status>`, `timeout`, `network_error`, `signing_error`. A log call never throws: an unserializable value logs a fixed fallback line. Each call site names its fields, so a whole event cannot be logged by accident.

### Configuration catalogue

| Name | Handler | Rule |
| --- | --- | --- |
| `INGEST_URL` | adapter | Required, full ingest URL. Missing, blank or non-`https` fails the cold start with an error naming the variable, never its value; no default (10.1, 10.2). |
| `AWS_REGION` | adapter | Runtime-provided fallback signing region. |
| none | ingest | Reads no variable (10.1). |

## Data Models

No new event fields exist. The adapter output is the contract's open or resolve variant, field by field as in the Mapper section. Ingest answers 202 with accepted and the event id, 400 with accepted false and a list of errors (a bare message, or at most 50 safe errors), and 500 with a generic internal error message (9.1, 9.3 to 9.5, 9.7). Alarm input is read only for: source, detail type, id, time, region, first resource, alarm name, configuration description, state value, timestamp and reason, and previous state value (logging only).

## Correctness Properties

A property is a statement that holds for all valid executions; each below becomes one property-based test.

- P1: for any ALARM event the mapper yields open level 2, never 1; for any OK event a resolve with no level (1.1, 2.1, 4.1)
- P2: for any state other than exactly ALARM or OK, the mapper skips, no request is sent, and one `alarm_state_ignored` line uses `null` for missing values (3.1, 3.2)
- P3: identity fields are copied unchanged, and an open and a resolve for one alarm share `dedupKey` (2.2, 4.1)
- P4: mapping the same event twice, under different faked clocks, gives byte-identical output (1.3, 8.6)
- P5: timestamp normalization preserves the instant to the millisecond, ends in `Z`, and rejects non-timestamps (5.1)
- P6: `occurredAt` comes from the state timestamp, else from the event time, else the event is skipped (5.1, 5.2, 5.3)
- P7: cleaned summary text is empty or 1 to 140 code points, has no brackets, controls, edge or doubled spaces, no split pairs, and is idempotent (6.1)
- P8: summary is the cleaned description, else the cleaned alarm name, else a skip, for open and resolve alike (6.2, 6.3)
- P9: `details` has only the three allowed keys, each present iff its source is a non-empty string, reason at most 500 units and never ends in half a pair (6.4, 6.5, 6.6)
- P10: every mapped event passes the contract schema and has no key outside it (1.2, 2.1, 6.4)
- P11: any single identity defect gives one `incident_event_malformed` line, no request and no throw (1.4, 2.3, 4.2)
- P12: events differing only in alarm name, account, region and ARN map to events differing only in the fields derived from them (10.4)
- P13: ingest answers 202 iff the validator accepts, otherwise 400 with at most 50 errors, always JSON, never calling `accept` on 400 (9.1, 9.3, 9.4, 9.9)
- P14: ingest writes exactly one received line after `accept` with the specified keys, and exactly one invalid line and no received line on 400 (9.6, 9.8, 10.3)
- P15: a 400 never contains client-supplied sentinel text, and every returned param key is in the allow-list (9.6)
- P16: status classification is success for 2xx, permanent for 400, 413, 1xx and 3xx, retryable for other 4xx and 5xx (7.6, 8.2, 8.3, 8.4)
- P17: for any two attempt outcomes there are at most 2 fetches, one terminal line, a retry line only when attempt 2 ran, a throw iff both were retryable, and identical bodies (8.1, 8.2, 8.3, 8.4, 8.5, 8.6)
- P18: every attempt is a freshly signed manual-redirect POST to the configured URL with an abort signal, and a signing failure sends nothing (7.3, 7.5, 7.6)
- P19: the signing region is taken from a standard API host, else the runtime region, else signing fails (7.3, 7.5)
- P20: every log line is single-line JSON with a non-empty `msg` first, no `level` key except in the received line, and no secrets or full input (10.5, 10.7, 10.8)
- P21: any mapped event round-trips through JSON and is accepted by ingest as a plain and as a base64 body (9.1, 9.2)
- P22: a missing, empty or whitespace `INGEST_URL` throws an error naming the variable but not its value (10.2)

## Error Handling

Skips and permanent failures log and return; only two consecutive retryable failures throw. Ingest returns 400 for any bad input and 500 for an `accept` or unexpected failure.

The Lambda timeout is derived from the worst case of two 5 s attempts plus the 1 s delay, plus margin; the value and the async retry settings are in the infra brief. A credential provider that hangs is bounded only by the Lambda timeout; the resulting retried invocation is accepted rather than adding a second timeout.

## Testing Strategy

Property-based tests use fast-check, at least 100 runs each, one test per property, tagged with the feature and property number. PBT applies because the mapper, cleaners, retry loop and ingest handler are input-varying logic with injected I/O; Terraform and AWS wiring are not tested here.

- Unit and example tests cover state transition rows, failure branches, sender scenarios with fake fetch and delay, the contract-example folders (every valid file gives 202, every invalid gives 400, read at test time), and real-shaped fixtures for metric and composite alarms.
- A global setup removes AWS credentials, replaces fetch and socket connect with recorders and fails any test that attempts network use.
- A static guard scans `services/` for demo names; build tests check outputs, determinism, standalone loading and failure isolation; an optional slow test deletes the demo folders in a copy.
- Contact-data checks on fixtures ignore ARN tokens, because account ids look like phone numbers.

## Open Questions

1. Proposed `msg` names (all rows marked Proposed, plus the `reason` and `errorCount` keys of `incident_event_invalid`): confirm or rename before `scripts/golden-path` depends on them.
2. C1 control characters and Unicode line separators are replaced in summaries, beyond the contract's forbidden range: keep or restrict.
3. `INGEST_URL` must be `https`, stricter than blank-only: keep, or allow `http` for local tests.
4. Default credential provider chain enlarges the adapter bundle and cold start: accept, or read the runtime credentials directly.
