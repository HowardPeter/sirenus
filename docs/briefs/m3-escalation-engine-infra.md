# Brief: M3 Escalation infra requests (from the escalation-engine design)

From: Kiro (spec `escalation-engine`). To: Claude Code. Owner: Phuoc.

## Goal

Deploy the M3 table, state machine and Lambdas, and the ack route, so a fake open posted to the core HTTP API opens an incident, runs the escalation and closes on resolve. Kiro writes no Terraform. Behaviour is in `.kiro/specs/escalation-engine/requirements.md`; decisions are in `.kiro/specs/escalation-engine/design.md`. This brief replaces nothing in `m2-escalation-adapter-infra.md` except the ingest settings listed under [Ingest changes](#ingest-changes).

## Module

M3 Escalation (code side). Code: `services/ingest`, `services/ack-api`, `services/notify-light`, `services/notify-call`, `services/mark-wait-ended`, `services/state-machine`, with the shared library in `services/engine`. Build: `cd services && npm ci && npm run build` writes one bundle per handler in `services/dist/`, each exporting `handler`.

| Function | Bundle | Handler |
| --- | --- | --- |
| ingest (exists) | `ingest.mjs` | `ingest.handler` |
| ack API | `ack-api.mjs` | `ack-api.handler` |
| light step | `notify-light.mjs` | `notify-light.handler` |
| call step | `notify-call.mjs` | `notify-call.handler` |
| after a wait ends (tier 1 or 2) | `mark-wait-ended.mjs` | `mark-wait-ended.handler` |

All Node 22, arm64 is fine. The state machine definition is `services/state-machine/escalation.asl.json`, loaded with `templatefile`.

## Requests (`infra/core/`)

### 1. DynamoDB table

- On-demand, one table, no GSI, no stream.
- Keys: partition key `pk` (string), sort key `sk` (string).
- TTL attribute: `expiresAt`, a number in epoch seconds. The engine writes it, never infra. Only `EVT#` items (the `eventId` guard) carry it: write time + 30 days. Incident, timeline event, step marker, dedupKey (`KEY#...`) and roster (`ROSTER`) items never expire, so an open incident never expires under its dedupKey lock.
- Point-in-time recovery is not needed.

### 2. Lambdas: memory, timeout, environment

| Function | Memory | Timeout | Environment |
| --- | --- | --- | --- |
| ingest | 256 MB | 10 s | `TABLE_NAME`, `STATE_MACHINE_ARN`, `TIER1_WAIT_SECONDS`, `TIER2_WAIT_SECONDS` |
| ack-api | 256 MB | 10 s | `TABLE_NAME` |
| notify-light | 256 MB | 10 s | `TABLE_NAME` |
| notify-call | 256 MB | 10 s | `TABLE_NAME` |
| mark-wait-ended | 256 MB | 10 s | `TABLE_NAME` |

- Ingest was 128 MB / 5 s in M2. It now does a DynamoDB transaction and `StartExecution` (and on resolve a transaction and `StopExecution`).
- The adapter's per-attempt timeout stays 5 s (M2 brief). The engine budgets conflict retries to well under that (a few short fixed delays), so a normal call answers in under 3 s. An attempt the adapter abandons at 5 s is safe to retry (requirements 3.3, 3.4), but keep the adapter timeout and its 15 s Lambda timeout as they are.
- `TIER1_WAIT_SECONDS` and `TIER2_WAIT_SECONDS`: positive whole numbers. Proposal for `dev`: `30` and `30`, pending the owner (design open question 1). The demo values are set later through the same variables.
- No other variable. No phone number, Connect value or secret is passed to any function.
- Each function has its own role and its own log group (so `scripts/golden-path` can count the new `msg` values per function).

### 3. IAM per function

`TABLE` is the one table ARN; there is no index ARN. `TransactWriteItems` has no IAM action of its own: it needs the per-item actions of the items it writes, so list those.

| Function | DynamoDB actions on `TABLE` | Other |
| --- | --- | --- |
| ingest | `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `ConditionCheckItem` | `states:StartExecution` on the state machine ARN; `states:StopExecution` on `arn:aws:states:<region>:<account>:execution:<state machine name>:*`; logs |
| ack-api | `GetItem`, `PutItem`, `UpdateItem`, `ConditionCheckItem` | `states:SendTaskSuccess` on `*` (task token actions do not support resource-level permissions); logs |
| notify-light | `GetItem`, `PutItem`, `UpdateItem`, `ConditionCheckItem` | logs |
| notify-call | `GetItem`, `PutItem`, `UpdateItem`, `ConditionCheckItem` | `states:SendTaskFailure` on `*`; logs |
| mark-wait-ended | `GetItem`, `PutItem`, `UpdateItem`, `ConditionCheckItem` | logs |

- Nobody gets `Scan`. The golden-path script runs with the owner's profile, so it needs no role from this brief.
- In M3 no function reads SSM. The call step reads the roster item, which holds a parameter name, not a number. M4 adds `ssm:GetParameter` and the Connect actions to the call step later; do not add them now.
- The ingest role also needs `states:StopExecution` because resolve stops the execution. A stop on a finished execution is a no-op for the code; it is not an error.
- State machine execution role: `lambda:InvokeFunction` on the three step functions (`notify-light`, `notify-call`, `mark-wait-ended`), including their `:*` version suffix, plus log delivery.

### 4. State machine

- Type Standard. One machine, definition from `services/state-machine/escalation.asl.json`.
- `templatefile` placeholders (the ASL contains these and no other `${...}`):

| Placeholder | Function |
| --- | --- |
| `${NotifyLightFunctionArn}` | notify-light |
| `${NotifyCallFunctionArn}` | notify-call |
| `${MarkWaitEndedFunctionArn}` | mark-wait-ended (the ASL passes `{"tier": 1}` or `{"tier": 2}`) |

- Logging: its own log group, level `ERROR`, `include_execution_data = false`. Reason: execution data holds the task token, which must not be logged.
- Execution name: the incident id (set by ingest, at most 80 characters, letters, digits, `-`, `_`).
- Input ingest sends (no PII, no event fields):

```json
{ "incidentId": "<id>", "tier1WaitSeconds": 30, "tier2WaitSeconds": 30 }
```

- The wait timeouts are read from `tier1WaitSeconds` and `tier2WaitSeconds` in the input, not from the definition. Do not add `TimeoutSeconds` constants.
- No X-Ray, no express workflow, no schedule.

### 5. Ack route on the core HTTP API

- `POST /v0/acks`, authorization `AWS_IAM`, payload format 2.0, integrated with the ack-api Lambda. Same API as `POST /v0/incident-events`.
- Request: `Content-Type: application/json`, body `{"incidentId": "<id>", "channel": "web" | "phone"}`. No tier, no token.
- Response: JSON `{"result": "...", ...}`. Statuses: 200 `acked`, 200 `already_acked`, 409 `not_waiting`, 404 `not_found`, 400 `bad_request`, 500 `internal_error`; an unsigned caller gets API Gateway's 403. The full table is in the design (Ack API).
- Callers: the owner's profile (golden-path script) now; the contact flow Lambda role in M4. No browser caller until the owner decides (design open question 2).

### 6. Roster seed (`scripts/`)

- Items in the table, written by the seed script. A real phone number is never in the script, the repo or the table.

| Attribute | Value |
| --- | --- |
| `pk` | `ROSTER` |
| `sk` | `TIER#1` and `TIER#2` |
| `tier` | number, `1` or `2` |
| `name` | display name |
| `role` | display role, for example `primary` and `secondary` |
| `phoneParameterName` | the SSM parameter name below (attribute name read by `services/engine/roster.ts`) |

- SSM parameters, SecureString, placeholder value `PLACEHOLDER`; the owner sets the real numbers by hand:

| Tier | Name |
| --- | --- |
| 1 | `/sirenus/<env>/roster/tier1/phone` |
| 2 | `/sirenus/<env>/roster/tier2/phone` |

- The M3 code never reads these parameters. A missing roster item is a valid case (design: Workflow): it is treated as a wait that ended without ack, so a seed that skips one tier is a useful test.

### 7. TestState (state machine tests)

- The tests call the Step Functions `TestState` API with a mock result or mock error for each task, so they do not invoke Lambdas or deploy anything. `TestState` supports `.waitForTaskToken` and Parallel states only when a mock is given. With a mock the role is optional, so **no test role is needed**.
- They live in a separate script, `npm run test:sfn` (run from `services/`), and are **not** part of `npm test`, so `npm test` passes without AWS credentials. Reason: a silent skip would hide missing coverage.
- In M3 `test:sfn` runs with the owner's profile only. There is no CI test workflow yet and CI deploy is not enabled. The profile needs `states:TestState` on `*` (the action has no resource scope).
- If a test ever runs without a mock, it needs a role that can invoke the three functions. Do not create one for M3.

### 8. Outputs (`infra/outputs/core.json`)

Add, alongside the existing ingest URL and adapter outputs:

- ack URL (full invoke URL including `/v0/acks`);
- table name and table ARN;
- state machine ARN and its log group name;
- function names and log group names for ack-api, notify-light, notify-call, mark-wait-ended;
- the roster SSM parameter names.

The existing ingest URL, ingest function name and ingest log group name stay.

## Ingest changes

Compared with the M2 brief: environment variables go from none to four (section 2); the role goes from logging only to table plus Step Functions (section 3); memory and timeout go from 128 MB / 5 s to 256 MB / 10 s. The route (`POST /v0/incident-events`, `AWS_IAM`) is unchanged.

## Done when

- A fake open posted to the ingest route gives one incident item, one execution, and `opened`, `light_set` (level 2) and `call_requested` (tier 1) timeline items.
- With both waits at 30 s and no ack: `escalated`, `light_set` (level 3), `call_requested` (tier 2), then `unacknowledged`, with the incident still open.
- `POST /v0/acks` with a valid incident id answers 200 `acked`; a second answers 200 `already_acked`.
- A fake resolve ends with `light_set` (level 0) then `closed`, and nothing after it.
- No phone number appears in the table, the logs or the state machine log group.
