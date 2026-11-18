# Requirements Document

## Introduction

Module M4 The Operator. The Operator turns the stub call of spec `escalation-engine` into a real phone call: it phones the on-call of the tier the Workflow reached, reads a fixed spoken script, and listens for a key. Key 1 acks through the existing Ack_API, so escalation stops. Key 9 replays the script. No key, a hang-up or voicemail is no ack, and the Tier_Wait escalates as in `escalation-engine` 4.1 to 4.4. Golden path steps 3, 4 and 5 are in `.kiro/steering/product.md`. The golden-path goal of under 60 seconds from alarm to call start is end-to-end and measured by `scripts/golden-path`, not by this module.

This spec changes finished M3 behaviour only through the items below; `escalation-engine` is not edited. The incident event shape comes only from `contracts/incident-event/v0` and the Timeline_Event shape from `escalation-engine` design "Proposed Timeline_Event shape"; neither is restated or extended here. Out of scope: the virtual phone and judge mode (it reuses the Script_Builder and the Voice_Config), Nova Sonic, Lex, key 2, SMS, answering-machine detection, call recording, inbound calls, the Drill opening story, and all Terraform.

## Glossary

- **Operator**: The voice caller: the call step, the Script_Builder and the Contact_Flow together.
- **Call_Step**: The Workflow step that places the call for one Tier (replaces `escalation-engine` task 5.5).
- **Call_Mode**: The setting `stub` or `real` that selects the stub call or the real call.
- **Script_Builder**: The shared pure function that turns incident data and a roster entry into the Script.
- **Script**: The full spoken text of one call, as SSML.
- **Voice_Config**: The one voice and speech-engine setting used by the Contact_Flow and the virtual phone.
- **Contact_Flow**: The Amazon Connect flow that plays the Script, reads keys and calls the Flow_Lambda.
- **Flow_Lambda**: The handler Connect calls on key 1; it posts the ack to the Ack_API.
- **Tier_Hint**: The optional `tier` field (1 or 2) of an Ack_API request that names the Tier the caller was called for.
- **Live_Tier**: The Tier of the live Tier_Wait. It is defined only while a wait is live, and is tier 2 in the exhausted stage after `unacknowledged` (`escalation-engine` 5.1).
- **Flow_Result**: The value the Flow_Lambda returns to the Contact_Flow: `acked`, `not_waiting` or `failed`.
- **Ack_API**, **Incident**, **Roster**, **Tier**, **Tier_Wait**, **Timeline_Event**, **Workflow**, **PII**: As in `escalation-engine`.

## Requirements

### Requirement 1: Choose stub or real call

**User Story:** As the owner, I want one setting that switches between the stub and the real call, so that nobody is dialled by accident.

#### Acceptance Criteria

1. THE Call_Step SHALL read Call_Mode from configuration, where the accepted values are exactly `stub` and `real` (case-sensitive).
2. WHERE Call_Mode is `stub`, THE Call_Step SHALL behave as in `escalation-engine` 8.3, read no phone number, call no Connect API, and write exactly one `call_requested_stub` log line per run.
3. IF Call_Mode is missing, empty or any other value, THEN THE Call_Step SHALL behave as in criterion 2 and write exactly one warning log line per run, so that a bad configuration never dials anyone.
4. WHERE Call_Mode is `real`, THE Call_Step SHALL place the call as in Requirement 2.

### Requirement 2: Place one call per tier

**User Story:** As an on-call engineer, I want my phone to ring once when my tier is reached, so that I am paged without repeats.

#### Acceptance Criteria

1. WHEN the Workflow reaches a Tier that has a Roster entry and Call_Mode is `real`, THE Call_Step SHALL read the phone number named by that entry from the secret store and ask Connect to call it with the Contact_Flow.
2. WHEN the Workflow retries the Call_Step for a Tier and Incident that already has a placed call, THE Call_Step SHALL place no further call, so that each Tier receives exactly one call per Incident.
3. WHEN the Call_Step asks Connect to place a call, THE Call_Step SHALL pass the Script, the Incident_Id and the Tier to the Contact_Flow as call attributes.
4. WHEN the Call_Step runs, including on every retry, THE Call_Step SHALL store the task token, as in `escalation-engine` design "Workflow".
5. WHEN the Call_Step runs for a Tier that has a Roster entry, THE Call_Step SHALL, in this order, write one `call_requested` Timeline_Event (shape and meaning of `escalation-engine` 7.6, no new Timeline_Event type), store the task token, check that the Incident is still open and not acked, and then ask Connect to place the call.
6. THE Workflow SHALL start the Tier_Wait at the `call_requested` Timeline_Event, as in `escalation-engine` 4.1 and 4.3, whether or not Connect accepts the call.
7. THE Operator SHALL NOT send the task token to any recipient outside the core, including Connect.
8. THE Operator SHALL NOT write the phone number, the source number, or the Connect instance and flow identifiers to any table item, Timeline_Event, Workflow input, call attribute, log line or API response, and SHALL read them from the secret store.
9. IF the Incident is closed or already acked when the Call_Step runs, THEN THE Call_Step SHALL ask Connect for no call, and the named failures of `escalation-engine` design "Workflow" (`IncidentNotOpen`, `NoRosterEntry`) SHALL still apply.

### Requirement 3: A failed call start leaves the wait live

**User Story:** As the owner, I want the timeout to decide when a call cannot start, so that escalation depends on time without ack and not on an error.

#### Acceptance Criteria

1. IF Connect refuses or fails to start a call, THEN THE Call_Step SHALL keep the Tier_Wait live and let it end through the normal path of `escalation-engine` 4.2 or 4.4.
2. IF the secret store or Connect returns a transient or throttling error, THEN THE Call_Step SHALL retry within the retry budget of 7.5.
3. IF the phone number cannot be read from the secret store, because of a non-transient error or because the retries of 3.2 end without success, THEN THE Call_Step SHALL treat the failure as in 3.1.
4. IF a call start fails, THEN THE Call_Step SHALL write exactly one log line with `msg` `call_start_failed` carrying only `incidentId`, `tier` and `errorCode`.
5. IF a Connect or secret-store failure ends a call start, THEN THE Call_Step SHALL write no Timeline_Event for the failure and send no failure signal to the Workflow; the named failures of 2.9 are not covered by this criterion.
6. WHILE a Tier_Wait is live after a failed call start, THE Ack_API SHALL accept a web ack for that Incident and end the wait through the same ack path as after a successful call start.
7. THE `call_start_failed` line SHALL contain no phone number, no source number and no raw error message.

### Requirement 4: What The Operator says

**User Story:** As an on-call engineer, I want a short, slow, predictable call, so that I understand the incident and know which key to press.

#### Acceptance Criteria

1. THE Script_Builder SHALL use only the Incident level, the Incident `summary`, the elapsed time since the alarm fired, the Tier and the on-call name as inputs.
2. THE Script_Builder SHALL say, in this order: who is calling, the on-call name (for example "Calling {name}."), the level, the `summary`, the elapsed time since the alarm fired, and the key menu "Press 1 to acknowledge. Press 9 to hear this again."
3. THE Script_Builder SHALL start the Script with the sentence "This is The Operator. Sirenus has detected an incident."
4. WHEN the Tier is 2, THE Script_Builder SHALL say after the on-call name that the primary did not answer.
5. THE Script_Builder SHALL return an identical Script for equal input, and the Script SHALL differ only by the inputs of 4.1.
6. THE Script_Builder SHALL read the `summary` verbatim and escape the five XML special characters (`&`, `<`, `>`, `"`, `'`) for SSML in the `summary` and in the on-call name; the length and character limits of the `summary` are those of `contracts/incident-event`.
7. THE Script_Builder SHALL give the Script a deep, slow delivery, and THE Operator SHALL take its voice and speech engine from the Voice_Config, which the Contact_Flow and the virtual phone share.
8. THE Contact_Flow SHALL play the Script from the call attribute without changing, adding or removing words, so that the words are defined only by the Script_Builder.

### Requirement 5: Keys

**User Story:** As an on-call engineer, I want key 1 to ack and key 9 to replay, so that I can act from the phone.

#### Acceptance Criteria

1. WHEN the caller presses 1, THE Contact_Flow SHALL call the Flow_Lambda, and THE Flow_Lambda SHALL post one ack to the Ack_API with the Incident_Id, the Ack_Channel `phone` and the Tier_Hint taken from the call attributes.
2. WHEN the Ack_API answers `acked` or `already_acked`, THE Flow_Lambda SHALL return `acked`, and THE Contact_Flow SHALL say "Acknowledged. Escalation stopped." and hang up.
3. WHEN the Ack_API answers `not_waiting`, THE Flow_Lambda SHALL return `not_waiting`, and THE Contact_Flow SHALL tell the caller the call came too late and hang up.
4. IF the Ack_API answers any other result, returns an error or does not answer in time, THEN THE Flow_Lambda SHALL return `failed`, and THE Contact_Flow SHALL say the ack could not be recorded, name the dashboard, and hang up.
5. THE Flow_Lambda SHALL return its result to the Contact_Flow within 4 seconds, including any retry of the Ack_API call.
6. WHEN the caller presses 9, THE Contact_Flow SHALL replay the Script, so that the Script plays at most 4 times in total (the first play and up to 3 replays), and then end the call.
7. IF the caller presses no key within 8 seconds, presses a key other than 1 or 9, or hangs up, THEN THE Contact_Flow SHALL end the call, and THE Operator SHALL send no ack, so that the Tier_Wait decides.
8. THE Flow_Lambda SHALL call the Ack_API as an IAM-signed caller, as in `escalation-engine` 5.9.

### Requirement 6: Tier hint on the Ack API

**User Story:** As an on-call engineer, I want a late ack on the primary's call not to count for the secondary, so that the timeline names the right person.

#### Acceptance Criteria

1. WHERE a request carries a Tier_Hint, THE Ack_API SHALL accept it as an optional input with the value 1 or 2; this requirement amends `escalation-engine` 5.1, 5.5 and 5.8 and answers `escalation-engine` design open question 4 with option (b).
2. WHEN a request carries a Tier_Hint equal to the Live_Tier, THE Ack_API SHALL record the ack as in `escalation-engine` 5.1.
3. IF a request carries a Tier_Hint lower than the Live_Tier, THEN THE Ack_API SHALL answer `not_waiting` and write no Timeline_Event.
4. IF a request carries a Tier_Hint higher than the Live_Tier, THEN THE Ack_API SHALL answer `not_waiting` and write no Timeline_Event.
5. IF a request carries a Tier_Hint that is not the integer 1 or 2, THEN THE Ack_API SHALL answer `bad_request` and write no Timeline_Event.
6. IF the Incident is already acked, THEN THE Ack_API SHALL answer `already_acked` whatever the Tier_Hint, and IF the Incident is unknown, THEN THE Ack_API SHALL answer `not_found` whatever the Tier_Hint.
7. WHEN a request carries no Tier_Hint, THE Ack_API SHALL behave exactly as in `escalation-engine` 5.1 to 5.9.
8. IF no wait is live, in the cases of `escalation-engine` 5.5 (between `escalated` and the tier 2 `call_requested`, or a closed Incident that was never acked), and a request carries no Tier_Hint or a valid Tier_Hint, THEN THE Ack_API SHALL answer `not_waiting` and write no Timeline_Event; criteria 5 and 6 keep precedence.
9. THE Ack_API SHALL check the Tier_Hint against the Tier stage in the same conditional write that records `acked`, so that an ack with Tier_Hint 1 is never recorded once `escalated` for tier 1 is written, and an ack that races the end of a Tier_Wait gives exactly one outcome, as in `escalation-engine` 5.6.

### Requirement 7: Independence and logging

**User Story:** As the owner, I want The Operator to stay inside the core's rules, so that Sirenus keeps working for any alert source.

#### Acceptance Criteria

1. THE Operator SHALL depend on nothing under `demo-harness/` or `infra/demo/` and contain no demo alarm name.
2. THE Operator SHALL keep every existing log `msg` value of `escalation-engine` and `escalation-adapter`, and list each new `msg` value in design.md.
3. THE Operator SHALL write log lines under `escalation-adapter` 10.5 and 10.8, and include no `summary`, `details` or PII in them.
4. THE Operator SHALL use "level" only for severity (0 to 3) and "tier" only for the on-call position in every name it exposes.
5. WHEN the Call_Step starts in Call_Mode `real`, THE Call_Step SHALL ask Connect to place the call within 5 seconds of the step starting, all retries of 3.2 included, and IF the 5 seconds end without a placed call, THEN THE Call_Step SHALL treat the failure as in 3.1.
6. THE Operator SHALL read roster numbers stored in E.164 format and apply no country filter, and IF a number is outside the country limits of the Connect instance, THEN THE Call_Step SHALL treat the failure as in Requirement 3.

## Superseded and amended items of `escalation-engine`

- 8.3: superseded when Call_Mode is `real`; unchanged for `stub`. 8.1, 8.2 and 8.4 still apply in both modes.
- 5.1, 5.5, 5.8: amended by Requirement 6; unchanged without a Tier_Hint.
- 1.3, 4.2: still true; 2.5 states how `call_requested` is written.
- Task 5.5: replaced by a `voice-operator` task of the same purpose.
- Design "Configuration": its statement that the call step reads no phone number or Connect value is superseded by Requirement 2 when Call_Mode is `real`.
- Design open question 4: answered by Requirement 6.
