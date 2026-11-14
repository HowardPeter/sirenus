# Brief: M3 Escalation (`escalation-engine`)

> From Claude Code to Kiro. This is the input for the new `escalation-engine` spec (M3). It is a brief, not a spec. Kiro writes the spec; the owner approves it.

## Goal

Turn an incident event into a real incident, page the primary, and escalate to the secondary if nobody acks. Stop as soon as someone acks or the alarm returns to OK. Every step writes one timeline event, so the control room, the golden-path script and the autopsy can all read the story from one place.

In M2 the ingest endpoint is a stub: it validates, logs one line and returns 202 through an `accept` seam. M3 replaces **only the body of `accept`**. The route, the IAM auth, the status codes and the validation stay.

Golden path: step 3 (incident opens, light and call go out), step 4 (no ack, escalate to the secondary, level 3), step 5 (ack stops escalation), step 7 (alarm OK closes the incident).

## Module

- **Module:** M3 Escalation. **Spec:** `escalation-engine`, a new spec. The M2 code side lives in `escalation-adapter` (done); refer to its requirements by ID, don't restate them. **Needs:** M2 (done) and `contracts/incident-event/v0`.
- **Where the code goes:** `services/ingest/` stays the HTTP shell (handler, body decoding, validation, response codes, the received log line) and keeps its M2 tests. Only `services/ingest/accept.ts` changes, into a thin call to new M3 code. All incident logic lives in **new folders** under `services/` (names are Kiro's design), so the M2 code and its properties are not reshaped.
- **Kiro builds**, in `services/`, one folder per handler with tests next to them:
  - the incident logic behind `accept` (open and resolve): conditional write, dedup, ordering guards, start the execution;
  - the **ack API** handler;
  - the Lambdas the state machine calls (create/close incident, notify light, notify call, mark escalated, mark unacknowledged). Names and split are Kiro's design.
  - the **state machine definition** (ASL JSON) in `services/`, not in `infra/`. Terraform loads it with `templatefile`, so use `${...}` placeholders for every Lambda ARN and name them in the infra brief you send back.
- **Claude Code builds** all Terraform and `scripts/golden-path`. See [Infra](#infra-claude-code-not-kiro).
- **Not built in M3, kept as seams:** the call (M4 Connect + Polly) and the light (M6 IoT). In M3 the light and call steps are stubs that only write a timeline event, so M3 passes without telephony or hardware. M4 and M6 replace the stub bodies, not the state machine shape.

## Contract

- **Incident event:** the only input shape is `contracts/incident-event/v0`. Read `contracts/incident-event/README.md`, in particular **Levels** and **Dedup and ordering**. Never redefine or extend the event. If a field is missing, ask the owner.
- **Levels vs tiers:** "level" is severity 0–3, "tier" is the on-call position (tier 1 primary, tier 2 secondary). Level 3 is set **only by the core**, on ack timeout. Never mix the words.
- **Timeline event:** there is **no contract yet**. `contracts/timeline-event` is drafted by the owner *after* this spec, from what you design (see the contract README, open question 1). So the spec's design must define the timeline item shape clearly, as a proposal for the owner to promote. The event types are fixed by the handbook: page (opened), light set, call requested, acked, escalated, unacknowledged, closed. Do not add a field to the incident event to carry any of it.
- **PII:** phone numbers live in SSM only. They never appear in DynamoDB, the timeline, the state machine input, logs or API responses. Names and roles may appear in the timeline (the UI status line says `Called {name} ({role}) at {time}.`).

## Behaviour (what must be true)

### Open

- `open` with no open incident for that `dedupKey` → create **one** incident, assign its id (core-assigned, unique, usable as a Step Functions execution name: at most 80 characters, letters, digits, `-`, `_`), start **one** execution, write the `opened` timeline event.
- The incident id **is the partition key**; each timeline event is one item in the same partition. One table total.
- **No duplicates:** an `open` for a `dedupKey` that already has an open incident does not create an incident or an execution. The contract's level rules apply: a higher level raises, the same or lower changes nothing. The MVP adapter sends level 2 only, so **level 1 and the 1 → 2 raise are LATER**: the spec states what M3 does with a level 1 event, and it must never page.
- **Enforced by a conditional write**, not by a read-then-write. A repeated `eventId` (EventBridge redelivery, adapter retry) is dropped.
- **Ordering guards** from the contract: ignore a `resolve` whose `occurredAt` is earlier than the open incident's start; record the last `resolve` `occurredAt` per `dedupKey` and ignore any `open` whose `occurredAt` is earlier (the zombie guard).
- **Durable before 202.** `accept` answers 202 only after the incident is written and the execution is started. If either fails, ingest answers 500, and the adapter's retry with the same `eventId` is safe. Starting the execution is idempotent.

### Escalate

1. Level 2, tier 1: light step and call step run **in parallel**; the call step names the tier 1 on-call from the roster.
2. The call step waits for an ack with a **task token**. The task **timeout is the tier 1 wait**.
3. On timeout: write `escalated`, raise the incident to **level 3**, light step at level 3 and call step for tier 2, wait again with the **tier 2 wait**.
4. On the second timeout: write `unacknowledged`. The incident stays open, at level 3, until the alarm resolves. There is no tier 3 and no repeat loop.
5. **Fear is data:** both waits are plain configured numbers (seconds). Nothing random, no jitter. They are an input to the state machine, not hard-coded in the ASL. See [Open decisions](#open-decisions-for-the-owner).

### Ack

- One **ack API**, one HTTP endpoint, called by the web button, the Connect contact flow Lambda (M4, key 1) and the virtual phone (P5). The caller says which incident and how it acked (`web` or `phone`); the API works out the tier from the incident's current state.
- The task token is **never given to a caller**. The ack API reads it from the incident's current wait, checks the incident is open and still waiting, records `acked` (who, tier, via, time) and releases the token.
- **Idempotent and race-safe:** a second ack, an ack after the timeout, an ack after the incident closed, and an ack that races the timeout each get a clear, stable answer and never double-write or restart escalation. Unknown incident → 404.
- **Auth:** IAM only in M3 (golden-path script, contact flow Lambda). A browser caller is the owner's decision, see below.

### Close

- `resolve` for an open incident closes it, whatever state it is in (waiting on tier 1, waiting on tier 2, acked, unacknowledged): write `closed`, light step at level 0, and **no further call or escalation** after that. Which mechanism stops the execution is Kiro's design; the test is "no `call_requested` or `escalated` after `closed`".
- `resolve` for a key with no open incident is a no-op (contract rule).
- A `resolve` that races an ack or a timeout leaves exactly one terminal story in the timeline.

### Roster

- Static: tier 1 and tier 2 on-call, in the same DynamoDB table (or as Kiro designs it). Each entry has a name, a role, a tier and the **name of an SSM parameter** that holds the phone number, never the number.
- Reading the number happens only inside the call step (the M4 seam). The M3 stub does not read it.
- No rotations, overrides or multiple teams (DROPPED).

## Done when

1. **Open:** the 3 valid CloudWatch-style events from `contracts/incident-event/v0/examples/valid/` through the real `accept` give one incident and one execution each. Each writes `opened`, one `light_set` at level 2 and one `call_requested` for tier 1.
2. **No duplicates:** a second `open` for the same `dedupKey` (same eventId, a new eventId, same level, lower level) creates nothing and starts nothing.
3. **Ordering:** a late `resolve` is ignored; an `open` older than the last `resolve` for that key is ignored (zombie guard); a `resolve` with nothing open is a no-op. All three are tested.
4. **State machine, 3 branches, with the Step Functions TestState API** (or the local equivalent the spec names): 
   - ack at tier 1 → escalation stops, no tier 2 call;
   - no ack at tier 1, ack at tier 2 → `escalated`, level 3, tier 2 call, then stops;
   - no ack at either → `escalated`, then `unacknowledged`, incident still open at level 3.
5. **Ack API:** first ack wins; repeat ack, late ack, ack after close and ack racing the timeout are tested and never double-write.
6. **Close:** `resolve` in each of the four states ends with `closed`, level 0, and no `call_requested` or `escalated` after it.
7. **Timeline:** every incident's timeline is ordered, has no gaps for the branch it took, and carries no phone number or other PII (a test greps for digits patterns in the written items).
8. **Waits** come from configuration; a test runs the branches with a short wait to prove it.
9. **Core independence:** no import from `demo-harness/` or `infra/demo/`; nothing in `services/` mentions `sirenus-page-` or the demo app. Fake events posted straight to ingest (no adapter, no demo) work.
10. `npm run build`, `npm test` and `npm run typecheck` pass; the new bundles are in `services/dist/`.

## Changes to `escalation-adapter`

`escalation-adapter` describes the ingest stub, so parts of it are wrong once M3 lands. Make small, deliberate edits there (not a rewrite) so the two specs never contradict each other:

- Requirement 9 and the `accept` seam: `accept` is now defined by `escalation-engine`; `incident_event_received` is still written after it completes (9.8 stays true).
- Requirement 10.1 ("ingest reads no environment variable") and 10.3 ("calls no AWS service, persists nothing"): ingest now needs the table name and state machine ARN, and calls DynamoDB and Step Functions. Keep the rest of 10 (no PII in logs, no `summary` or `details` in logs, no import of the demo).
- The M2 brief says the adapter's retries rely on a stable `eventId`; the dedup that makes that safe is built here, in `escalation-engine`.
- Keep the **log `msg` strings** that `scripts/golden-path` counts: `incident_event_received`, `incident_event_sent`, `alarm_state_ignored`, `incident_event_rejected`, `incident_event_retry`, `incident_event_failed`, `incident_event_invalid`. Add new ones for M3 in the `escalation-engine` design and list them there so I can count them.

## Infra (Claude Code, not Kiro)

Listed so the spec doesn't ask for it. After this spec, send me an infra brief in the same shape as `docs/briefs/m2-escalation-adapter-infra.md` with the table key schema, any GSI and TTL, the ASL placeholder names, memory and timeout per Lambda, and the config values. I add the following to `infra/core/`; the owner applies it.

- Step Functions Standard state machine from your ASL, with logging to its own log group.
- The DynamoDB table (on-demand), with the keys, indexes and TTL you specify.
- The new Lambdas from `services/dist/*.mjs` (Node 22), each with its own role and log group; ingest gets `dynamodb` and `states:StartExecution` on those resources only.
- The ack route on the core HTTP API, `AWS_IAM`, integrated with the ack Lambda; the Lambda role gets `states:SendTaskSuccess` and the table.
- The roster's SSM parameters (SecureString, placeholder values, the owner sets the real numbers by hand) and a roster seed script in `scripts/`. No real phone number is ever committed.
- Outputs into `infra/outputs/core.json`: ack URL, table name, state machine ARN, new function names and log group names.
- `scripts/golden-path` steps 2, 3 and 5 against the HTTP API and the AWS SDK: post fake open → wait for the tier 1 call event; wait for the escalation event; post the ack → check the timeline; post the resolve → check the close. It prints the alarm → light and alarm → call times.

## Out of scope

- The real call: Connect, Polly, the contact flow, key presses (M4). The real light: IoT, MQTT, shadow, firmware (M6). Telegram (M5, LATER).
- The WebSocket push, the control room screens and the read API for the UI (M7). The golden-path script reads the table with the SDK in P1.
- The temporary web Ack button and rough virtual light in `web/` (a separate brief, after the ack API shape is settled).
- Rotations, overrides, multiple teams, RBAC, inbound calls, SMS, level 1 Whisper, burn-rate numbers in `details`.
- Autopsy and drill scoring (M8, M9); they only read the timeline.

## Open decisions for the owner

1. **Ack timeout per tier** is TBD in the handbook. The brief needs a number to test with. Proposal: 30 s per tier for `dev` and the golden-path script (keeps the no-ack run short), a longer demo value set later through config. Please confirm or change.
2. **Who calls the ack API from a browser.** IAM covers the script and the contact flow Lambda. A browser needs another authorizer (Cognito arrives with M7 in P3). For the temporary web button in P1, choose: pull a minimal Cognito authorizer forward, or skip the button and use the script until P3.
3. **Timeline event contract.** Confirm that the spec's design proposal is promoted to `contracts/timeline-event` by the owner after approval, as the contract README plans.
