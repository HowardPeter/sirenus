# Design Document

## Overview

Module M4 The Operator. The design replaces the body of the stub call step with a real call placed through Amazon Connect, adds the shared Script_Builder, a Flow_Lambda that Connect calls on key 1, and a Tier_Hint on the Ack_API. Incident fields come only from `contracts/incident-event/v0`; the Timeline_Event shape and the Ack_API status table come from the `escalation-engine` design and are not restated. Levels are severity 0 to 3, tiers are on-call positions. Exact resource names, variable names, memory and timeouts are in `docs/briefs/m4-voice-operator-infra.md`; this design keeps the decisions and the reasons.

Guiding decisions:

- **The timeout decides, never an error.** A failed call start is a log line and an alarm, not a Workflow failure and not a timeline event. Reason: fear is data (`.kiro/steering/product.md`); escalation depends on time without ack, so equal inputs escalate the same way (3.1, 3.5).
- **Words live in tested code.** The Script_Builder owns every word of the Script; the Contact_Flow plays an attribute as-is. Reason: a flow edit cannot change what is said, and the virtual phone speaks the same words (4.8).
- **One path to ack.** The Flow_Lambda posts to the same Ack_API as the web button. Reason: one path means one thing to test (`.kiro/steering/tech.md`).
- **No new Lambda for the Tier_Hint.** It extends `services/ack-api/`. Reason: the hint is one more input to the same conditional write.
- **Stub stays untouched.** `CALL_MODE=stub` runs the M3 code path unchanged. Reason: the M3 tests of `escalation-engine` task 5.5 keep passing and nothing dials by accident (1.2, 1.3).

## Architecture

```mermaid
flowchart TD
  W[Workflow: call step, task token] --> C[notify-call]
  C -->|call_requested, token store| T[(Table)]
  C -->|real: StartOutboundVoiceContact| CN[Connect: Operator flow]
  CN -->|plays Script attribute| P((Phone))
  P -->|key 1| CN -->|invoke| F[operator-flow-ack]
  F -->|IAM-signed POST /v0/acks, channel phone, tier hint| A[Ack API]
  A -->|record ack, SendTaskSuccess| W
  P -->|key 9| CN
  P -->|no key / hang-up| W2[Tier_Wait times out: escalate as M3]
```

### Code layout under `services/`

`notify-call/` is the Call_Step. Its `handler.ts` keeps the M3 shared prefix and the stub branch; a new `real-call.ts` holds the real branch. It replaces `escalation-engine` task 5.5. `operator-flow-ack/` is the new Flow_Lambda. `ack-api/` gains the Tier_Hint and extends `escalation-engine` task 5.1; its tests 5.2 and 5.3 stay as they are. `shared/operator-script.ts` is the Script_Builder, pure, no AWS imports, shared by the Call_Step and the P5 virtual phone. `shared/operator-voice.ts` parses the Voice_Config value, also pure.

Tests live in `services/tests/<handler>/`, helpers in `services/tests/support/`. Nothing imports from `demo-harness/` or `infra/demo/`, and no demo alarm name appears (7.1).

## Components and Interfaces

### Call_Step

The shared prefix is the M3 code: read the roster entry, check the incident is open, write `call_requested` once per tier (the step marker makes retries safe), store the current task token. The Call_Mode then forks.

- **Mode parsing.** The mode is read on every run; only the exact strings `stub` and `real` count. Anything else, including missing and empty, runs as stub and logs `call_mode_invalid` once, with only the word `missing` or `unknown`, never the value. Reason: a mistyped value must never dial (1.1 to 1.3).
- **Stub fork.** Exactly the M3 tail: log `call_requested_stub`, read no SSM, call no Connect API (1.2).
- **Real fork order (2.5).** `call_requested` written, token stored, then the incident is re-read. Closed: SendTaskFailure `IncidentNotOpen`, as in M3. Acked, or the tier stage already moved on: return normally with no call and no failure signal, because the ack path already released the wait and a failure signal on a finished task is wrong. Open, not acked, stage matches: read configuration and ask Connect. A missing roster entry is caught earlier, in the prefix, as `NoRosterEntry` (2.9).
- **`call_requested` before Connect, reason.** The wait is a task-token timeout that starts with the task, and the timeline records that the Operator was asked to page the tier. That stays true when Connect refuses, so the timeout path and the timeline never depend on Connect's answer (2.6). The Call_Step does not extend the wait; the Connect budget is spent inside it, which is why the budget is 5 s (7.5).
- **Failures are not signalled.** After a Connect or SSM failure the step returns normally with a `call_failed` result and the token stays stored. The task keeps waiting, the web ack still works (3.6), and the timeout ends the wait through `mark-wait-ended` as in M3. No SendTaskFailure, no timeline event (3.1, 3.5).
- **Elapsed time input.** Elapsed time runs from the incident's `occurredAt` to the `at` of the `call_requested` event, read back by its sequence number. Reason: a retried step then builds the identical Script, so the Connect request is identical on retry and the client token never meets different parameters.

### Reading configuration

The Call_Step reads, in one SSM batch call: the roster number parameter named in the roster entry, the Connect instance id, the Operator flow id, the source number and the Voice_Config. Reason: one call has one failure point and one share of the time budget. Values are not cached across runs, because volume is one call per tier per incident and a changed number must apply at once.

- **How the names are learned.** The roster entry names its own number parameter, as in M3. The other four names are a fixed suffix appended to one prefix that infra passes in a single environment variable. Reason: one variable carries the `<env>` part, so no name is hard-coded in code and no second variable can disagree with the first. The variable name, the suffixes and the full names are in the infra brief.
- **Secrets versus plain values.** The roster numbers and the source number are SecureString and are decrypted by the batch call. The instance id, the flow id and the Voice_Config are plain String parameters. Reason: KMS decrypt is then needed only where a secret is read (the Voice_Config decision is below).
- **Missing names are a failure, not a throw.** The batch call does not raise an error for a name that does not exist; it lists it as invalid in a successful answer. A non-empty invalid list is therefore a non-transient failure with `errorCode` `ParameterNotFound`, handled as 3.3, and Connect is never called with a missing value. The same check covers a value that came back empty.
- No value is logged, stored or passed anywhere except to Connect as destination, source and ids (2.8).

### Exactly one call per tier

The Connect request carries a client token made from the incident id and the tier. Reason: Connect returns the same contact for a repeated token, so a Step Functions retry, a Lambda retry after a timeout, or a retry inside our own policy cannot ring the phone twice, even when the first request succeeded but its answer was lost. Connect keeps a client token for a limited period (documented as days), far longer than any wait. An idempotency-conflict answer counts as "already placed" and logs `call_placed`, not a failure. Incident ids use only letters, digits, `-` and `_` and tiers are 1 or 2, so the token is always valid and holds no phone data (2.2).

### Retry policy and time budget (3.2, 3.3, 7.5)

The design owns this policy; the SDK clients make one attempt each so nothing retries behind our back.

- **One 5 s deadline** counts from the start of the step, including the shared prefix, the SSM read and every retry. Reason: 7.5 measures from step start, and the table work uses the first second or two of a warm run.
- **Which errors retry:** throttling, service unavailable, internal service errors and request timeouts, for the SSM read and for the Connect request. Everything else (parameter not found, access denied, invalid number, outside country limit, quota exceeded, destination not allowed) is final at once. Reason: a retry cannot fix them and only burns the wait.
- **Shape:** at most 3 attempts per remote call, a pause of 200 ms before the second and 600 ms before the third, fixed with no random jitter (repeatable drills). Each attempt is capped by the time left on the deadline and by 2 s, and none starts when less than 1 s is left.
- **Out of budget** counts as a failed start with `errorCode` `DeadlineExceeded`.
- **A request that times out on our side but succeeded at Connect** is not repeated as a second call, because the token is stable.

### Failure recording (3.4, 3.7)

On a failed start the step writes one `call_start_failed` error line with the fields of the log catalogue. `errorCode` is the SDK error name, `ParameterNotFound`, `DeadlineExceeded`, or `UnknownError` for anything unnamed. The error message, which can echo a number, is never read into the log.

### Script_Builder (Requirement 4)

A pure module in `services/shared/`.

- **Inputs are exactly the five of 4.1:** level, `summary`, elapsed time, tier, on-call name. No clock, no randomness, so equal input gives equal output (4.5).
- **Spoken order (4.2 to 4.4):** the opening sentence "This is The Operator. Sirenus has detected an incident."; "Calling {name}."; for tier 2 only, a sentence that the primary did not answer; the level in words; the `summary`; the elapsed time; the key menu sentence. The fixed sentences are literals in the module, pinned by tests.
- **Elapsed wording:** under one minute says "less than a minute ago"; otherwise whole minutes rounded down, "N minutes ago" ("1 minute ago" for one). Reason: the call starts inside 60 s of the alarm, so seconds would be false precision, and fixed buckets keep the Script repeatable.
- **Escaping:** all five XML special characters (`&`, `<`, `>`, `"`, `'`) in both the `summary` and the on-call name. Reason: the contract limits the summary but the roster name has no limit, and escaping all five is cheap and stays correct if the contract changes (4.6).
- **The summary is read verbatim.** The builder adds no full stop inside the summary text and does not reduce it to one sentence. Because the generative engine needs prosody around full sentences, the builder places a fixed separator stop after the summary text, outside it, inside the same prosody element. A summary that already ends in a stop then has two stops in a row, which is harmless in speech. Reason: 4.6 and the verbatim property stay true, since the text between the fixed markup is exactly the escaped input.
- **Delivery:** each spoken sentence is wrapped in a prosody element with a slow rate and no pitch (see Voice_Config).
- **Intro slot for M8:** one defined place after the opening sentence where an optional lead-in sentence can be added later. Nothing is built for it now.

### Voice_Config

One SSM parameter holds the voice id and the engine as one value. It is a plain String parameter, not a SecureString. Reason: a voice name is not a secret, and the P5 virtual phone backend then reads it without KMS decrypt rights. The Call_Step reads it with the other parameters and passes both parts to the flow as call attributes; the P5 backend reads the same value through its own path.

**Value format (pinned).** The parameter holds one JSON object with exactly the two string keys `voiceId` and `engine`, for example `{"voiceId":"Matthew","engine":"generative"}`. Reason: JSON needs no separator rule, so a voice id or engine can never collide with a delimiter. Terraform renders exactly this object from `var.operator_voice`; the how is in the infra brief. `shared/operator-voice.ts` is the only reader.

**Malformed value.** The parser rejects text that is not JSON, is not an object, lacks a key, or has a key that is empty or not a string. Extra keys are ignored, so a later field cannot break a running call. A rejected value is a failed start with `errorCode` `ParameterNotFound`, handled as 3.3: no Connect request, no guessed or default voice, and the wait runs to its timeout. The value is never logged. The parser does not check that the pair is supported; the Set voice error branch covers that.

**Decision (owner): voice `Matthew`, engine `generative`.** Reason: the phone and the P5 virtual phone must sound the same, and only a Polly-supported pair works in both the Connect flow and Polly SynthesizeSpeech. Checked against current AWS documentation: the [Polly generative voice list](https://docs.aws.amazon.com/polly/latest/dg/generative-voices.html) includes Matthew (en-US) and the engine is available in us-east-1, and the Connect [Set voice block](https://docs.aws.amazon.com/connect/latest/adminguide/set-voice.html) lists generative as a supported engine alongside standard and neural. The same two strings therefore work in the flow and in Polly SynthesizeSpeech for the virtual phone, so with this value the two cannot drift. The earlier value `connect:agentic` is a Connect-only engine that Polly does not accept, so it is not used.

**Dynamic voice in the flow.** The Set voice block can set the voice and the engine dynamically. Two rules from the same page apply: when the speaking style is overridden (needed to choose a generative engine) the engine and the style must also be set dynamically, and an invalid voice or an engine the voice does not support takes the error branch. The documentation shows dynamic values from the external (Lambda result) namespace; it does not state that the user-defined contact attribute namespace works for these fields. This is not confirmed. Decision: the flow reads the voice and engine from call attributes, and if the first real call takes the Set voice error branch, the fallback is that the flow template carries the voice fixed, rendered from the same Voice_Config value at deploy time. Reason: the single source of the value stays the parameter in both cases. The infra brief states both forms.

**Prosody note.** The [Polly prosody documentation](https://docs.aws.amazon.com/polly/latest/dg/prosody-tag.html) says generative voices honour `rate` and `volume`, not `pitch`, and that the tag may wrap only full sentences. The design therefore uses only `rate`, wrapping full sentences, and takes the "deep" part of 4.7 from the voice itself. Whether the Connect flow honours `rate` for this engine is confirmed by ear on the first real call.

### Contact_Flow behaviour (Requirement 5)

The flow:

1. Sets the voice from the voice and engine attributes (or the fixed voice of the fallback).
2. Plays the Script attribute as SSML, unchanged (4.8), and waits for one digit for 8 s.
3. **1:** invokes the Flow_Lambda with a 5 s limit. By `result`: `acked` says "Acknowledged. Escalation stopped." and hangs up; `not_waiting` says the call came too late and hangs up; `failed`, or a Lambda error or timeout in the flow, says the ack could not be recorded, names the dashboard, and hangs up (5.2 to 5.4).
4. **9:** replays the Script while fewer than 4 plays have happened (first play plus 3 replays); a 9 after the fourth play ends the call. Key 1 stays valid after the last play (5.6).
5. **No key in 8 s, any other key, or hang-up:** hangs up and sends nothing (5.7).

The fixed lines in steps 3 and 4 are flow text and not part of the Script. The attribute names and the flow's template inputs are in the infra brief.

### Flow_Lambda (5.1 to 5.5, 5.8)

Connect passes the contact attributes. The Lambda reads the incident id and the tier (the text "1" or "2" becomes an integer) and posts one IAM-signed ack to the Ack_API route with channel `phone` and the Tier_Hint, signing with the function role's credentials. An absent or malformed attribute returns `failed` without calling the Ack_API.

The result follows the Ack_API answer. A 200 `acked` or 200 `already_acked` gives `acked`. A 409 `not_waiting` gives `not_waiting`. Every other answer gives `failed`: 400, 403, 404, 500, any other status, a network error, or a missed deadline.

- **Signing:** the request is signed with the existing SigV4 signer, which moves from `services/cloudwatch-adapter/signer.ts` to `services/shared/signer.ts`. Reason: core code must not import from an adapter folder (`.kiro/steering/structure.md`), and one signer means one thing to test. `cloudwatch-adapter/signer.ts` keeps a one-line re-export, so the adapter and its tests stay unchanged and green.
- **Budget:** one 4 s deadline from handler start, below the flow's 5 s limit so the flow still gets an answer after a cold start. Reason: Connect treats a late Lambda as an error, and the caller would hear the failure line although the ack may have been recorded.
- **Retry:** at most one retry, only for a 5xx or a network error, and only when at least 1.5 s remain. Reason: the Ack_API is idempotent (a repeat gives `already_acked`, which maps to `acked`), and the deadline guarantees nothing outlives the limit (5.5).
- **Result shape:** one flat string key, because Connect reads only flat string values.
- The Ack_API URL comes from the infra outputs through an environment variable, not SSM, since it is not a secret.

### Ack API: Tier_Hint (Requirement 6)

The handler accepts an optional `tier` field. It still answers 400 as before for a bad id, a bad channel or an unreadable body. A hint that is present but not the integer 1 or 2 is passed to the core marked invalid instead of being rejected up front. Reason: 6.6 gives `not_found` and `already_acked` precedence whatever the hint.

Decision order in the core, after the incident item is read:

1. Unknown incident: `not_found`.
2. Already acked: `already_acked` with the first tier and channel.
3. Invalid hint: `bad_request`, nothing written; the log line is `ack_rejected` with code `bad_request`.
4. No live wait (closed never acked, between `escalated` and the tier 2 `call_requested`, or a live stage with no token): `not_waiting`, whatever the hint (6.8).
5. Hint not equal to the Live_Tier, lower or higher: `not_waiting`, nothing written (6.3, 6.4). The Live_Tier is derived as in `escalation-engine` 5.1: the stage tier, or tier 2 in the exhausted stage.
6. Otherwise the one transaction of M3 records the ack.

**Atomicity (6.9).** The Live_Tier of step 5 comes from the tier stage read in this pass, and the M3 transaction already conditions on that same stage and on the wait token. A hint of 1 therefore cannot be recorded once `escalated` for tier 1 has moved the stage: the condition fails, the loop re-reads, and the next pass gives `not_waiting` or `already_acked`. No new write path and no second condition is needed, and the same loop gives one outcome for an ack that races the end of a wait (`escalation-engine` 5.6).

**No hint (6.7).** Steps 3 and 5 are skipped and the rest is the M3 code, so every M3 Ack API test passes unchanged. The status table of the `escalation-engine` design is unchanged; its `bad_request` row gains one cause.

This answers `escalation-engine` design open question 4 with option (b) and amends its requirements 5.1, 5.5 and 5.8.

## Data Models

No new table items, no Timeline_Event type, no contract change. The Script and the call attributes are never stored. The call attributes are the incident id, the tier as text, the Script, and the voice and engine; their exact names are in the infra brief. This design supersedes the `escalation-engine` design "Configuration" statement that the call step reads no phone number or Connect value.

### Log `msg` catalogue

Every existing value of `escalation-adapter` 10.6 and `escalation-engine` stays, including `call_requested_stub`, `ack_recorded` and `ack_rejected`. New values carry no phone number, source number, `summary`, `details` or error message (7.2, 7.3). `scripts/golden-path` and the metric filter in the infra brief consume this table.

| `msg` | Severity | Fields | When |
| --- | --- | --- | --- |
| `call_mode_invalid` | warn | `configured` (`missing` or `unknown`) | mode was not `stub` or `real` |
| `call_placed` | log | `incidentId`, `tier`, `contactId` | Connect accepted the call or reported it already placed |
| `call_skipped` | log | `incidentId`, `tier`, `reason` (`acked` or `stage_moved`) | incident changed before dialling |
| `call_start_failed` | error | `incidentId`, `tier`, `errorCode` only | SSM or Connect failure, or deadline |
| `flow_ack_result` | log | `incidentId`, `result` | Flow_Lambda answered the flow |
| `flow_ack_failed` | warn | `incidentId`, `status` or `errorCode` | Ack_API call failed |

## Correctness Properties

- P1: for any config value, only exact `stub` or `real` selects a mode; anything else behaves as stub with no SSM or Connect call and one warning (1.1, 1.2, 1.3)
- P2: for any retry count and failure injection, Connect receives at most one distinct contact per incident and tier (2.2)
- P3: for any incident state, a Connect request happens only after `call_requested` is written and the token is stored, and never for a closed or acked incident (2.5, 2.9)
- P4: for any roster, config and run, no table item, timeline event, log line, Workflow input, call attribute or response contains the phone or source number (2.8, 3.7)
- P5: for any SSM or Connect failure sequence, the wait stays live, no timeline event and no failure signal is written, and exactly one `call_start_failed` with only three fields is logged (3.1, 3.3, 3.4, 3.5)
- P6: for any latency and transient-error sequence on a fake clock, the Connect request is placed or the failure recorded within 5 s of step start, and only transient errors are retried (3.2, 7.5)
- P7: for any non-empty invalid-name list or empty value from the batch read, no Connect request is made and `call_start_failed` carries `ParameterNotFound` (3.3, 2.1)
- P8: for any equal inputs the Script is identical, and for any change of level, tier, name, summary or elapsed time only the matching sentences change (4.1, 4.5)
- P9: for any summary and name, including all five XML special characters, the Script is well-formed SSML and the decoded text of each equals its input verbatim with no added stop inside it (4.6)
- P10: for any input, the Script starts with the opening sentence, ends with the key menu, keeps the spoken order, and mentions the unanswered primary if and only if the tier is 2 (4.2, 4.3, 4.4)
- P11: for any Ack_API answer or fault, the Flow_Lambda result follows the mapping and returns within 4 s of start even when the Ack_API is slow (5.2, 5.3, 5.4, 5.5)
- P12: for any incident state and hint, the answer follows the decision order, and `not_found` and `already_acked` win over every hint (6.1 to 6.6, 6.8)
- P13: for any incident state, a request with no hint gets the same answer and writes as before the hint existed (6.7)
- P14: for any interleaving of a hinted ack and the end of a Tier_Wait, exactly one outcome is recorded and a hint of 1 is never recorded after `escalated` for tier 1 (6.9)

## Error Handling

- **SSM or Connect failure:** logged once as `call_start_failed`; the wait runs to its timeout (3.1 to 3.5).
- **Missing parameter:** reported by the batch read as invalid names; handled as a failed start with `ParameterNotFound`, never a Connect call with a missing value (3.3).
- **Closed incident before dialling:** `IncidentNotOpen` through SendTaskFailure, as in M3. **Missing roster entry:** `NoRosterEntry`, as in M3 (2.9).
- **Step retry or Lambda timeout after the call was placed:** the stable client token returns the same contact; no second ring (2.2).
- **Release failure after an ack:** unchanged from M3; the ack stays recorded.
- **Flow_Lambda failure or timeout:** the caller hears the failure line and can use the dashboard; the Tier_Wait still decides if nothing was recorded (5.4).
- **Set voice error branch:** the call would play with the default voice; the fallback in Voice_Config applies and the first real call checks it.
- **Unanswered call, voicemail or hang-up:** no key, no ack, the timeout escalates (5.7).
- **Number outside the Connect country limit:** Connect refuses and the step handles it as a failed start (7.6).

## Testing Strategy

PBT applies to the pure and mock-backed logic: Script_Builder, mode parsing, retry and budget on a fake clock, the configuration read, Flow_Lambda mapping and Tier_Hint decisions. It does not apply to the Contact_Flow, SSM or Connect wiring, which are checked by hand.

- Property tests (Vitest with fast-check, at least 100 runs, tagged `Feature: voice-operator, Property N`) cover P1 to P14 on the in-memory table model of `escalation-engine`, with a fake Connect that has client-token semantics, a fake SSM that can return invalid names, and a fake clock.
- Example tests: the Scripts for level 2 / tier 1 and level 3 / tier 2, a summary and a name with all five special characters, each Ack_API answer to Flow_Result, the M3 stub tests of task 5.5 under `CALL_MODE=stub`, and the M3 Ack API tests with no hint.
- The M3 PII scan is extended to the new handlers and log lines. `npm run build`, `npm test` and `npm run typecheck` pass and the bundles land in `services/dist/`.
- By hand, as in the brief: a real call with `call_mode = "real"`, the Set voice block taking the voice from attributes (else the fallback), `rate` honoured by ear, key 9 replay, no-key escalation, key 1 on tier 2, and a late key 1 on the primary's call.
