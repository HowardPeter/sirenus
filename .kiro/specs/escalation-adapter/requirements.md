# Requirements Document

## Introduction

Code side of module M2 Detection: the CloudWatch_Adapter maps a CloudWatch alarm state change to an Incident_Event and posts it, SigV4-signed, to the Ingest_Stub, which validates it, hands it to an `accept` step, answers 202, 400 or 500 and logs one line. The `accept` step is a seam whose behaviour belongs to spec `escalation-engine`. The event shape comes only from `contracts/incident-event/v0/schema.json`; where the contract README and `docs/briefs/m2-escalation-adapter.md` disagree, the contract wins. Out of scope: Terraform and infra requests (see `docs/briefs/`), state machine, storage, roster, ack API, voice, beacon, dedup and ordering guards (M3), level 1 Whisper, burn-rate numbers in `details`, and alert sources other than CloudWatch.

## Glossary

- **Incident_Event**: The document defined by `contracts/incident-event/v0/schema.json`, open (carries a level) or resolve (carries none).
- **Alarm_State_Change_Event**: The EventBridge event "CloudWatch Alarm State Change" (source `aws.cloudwatch`) for a metric or composite alarm.
- **Alarm_ARN**: The first element of `resources` of that event.
- **Current_State / Previous_State**: `detail.state.value` / `detail.previousState.value` of that event.
- **Event_Time**: The top-level `time` of that event.
- **CloudWatch_Adapter**: The Lambda in `services/cloudwatch-adapter`.
- **Ingest_Stub**: The Lambda in `services/ingest` behind `POST /v0/incident-events`.
- **INGEST_URL**: The adapter's only required configuration, the full URL of that endpoint.
- **Attempt**: One signed POST to INGEST_URL with its own signature and 5 s timeout; at most 2 per invocation, 1000 ms apart.
- **Retryable_Failure**: An Attempt that ends in a network error, timeout, signing failure, HTTP 5xx, or HTTP 4xx other than 400 and 413.
- **Log_Line**: One console call writing one single-line JSON object with a `msg` key. Severity is the console method, never a key.
- **Absent_Marker**: JSON `null`, written in place of a missing value in a Log_Line.
- **PII**: Phone numbers, email addresses, names and other on-call contact data.

## Requirements

### Requirement 1: Open an incident when an alarm enters ALARM

**User Story:** As an on-call engineer, I want an alarm in ALARM to become an open incident event, so that the core pages the primary.

#### Acceptance Criteria

1. WHEN the CloudWatch_Adapter receives an Alarm_State_Change_Event whose Current_State is `ALARM`, with a Previous_State of `OK`, `INSUFFICIENT_DATA`, `ALARM` or absent, THE CloudWatch_Adapter SHALL build one open Incident_Event with level 2 and never level 1.
2. THE CloudWatch_Adapter SHALL build every Incident_Event so that it passes the contract schema and carries no field the schema does not define.
3. WHEN the same Alarm_State_Change_Event is received more than once, THE CloudWatch_Adapter SHALL build byte-identical Incident_Event bodies, with no dependence on wall-clock time, random values or invocation count.
4. IF an `ALARM` event lacks data needed for a schema-valid Incident_Event, THEN THE CloudWatch_Adapter SHALL emit no partial event and SHALL follow the failure rules of Requirements 4 to 8.

### Requirement 2: Resolve an incident when an alarm returns to OK

**User Story:** As an on-call engineer, I want a recovered alarm to close the incident, so that the light turns green and escalation stops, even after a data gap.

#### Acceptance Criteria

1. WHEN the CloudWatch_Adapter receives an Alarm_State_Change_Event whose Current_State is `OK`, with a Previous_State of `ALARM`, `INSUFFICIENT_DATA` or absent, THE CloudWatch_Adapter SHALL build a schema-valid resolve Incident_Event with no level, without filtering on the Previous_State.
2. THE CloudWatch_Adapter SHALL give a resolve Incident_Event the same `dedupKey` as the open Incident_Event of the same alarm, so that the core can match them.
3. IF a resolve Incident_Event cannot be built schema-valid, THEN THE CloudWatch_Adapter SHALL emit no event and SHALL follow the failure rules of Requirements 4 to 8.

### Requirement 3: Ignore INSUFFICIENT_DATA and unmapped states

**User Story:** As an on-call engineer, I want missing metric data and surprise state values to stay quiet, so that nobody is paged and nothing invalid is sent.

#### Acceptance Criteria

1. IF the Current_State is not exactly `ALARM` or `OK` (case-sensitive), including `INSUFFICIENT_DATA`, any other string, an empty value, a non-string or an absent value, THEN THE CloudWatch_Adapter SHALL build no Incident_Event, send no request to INGEST_URL, call no other AWS service and complete without throwing.
2. WHEN the CloudWatch_Adapter skips an event under criterion 1, THE CloudWatch_Adapter SHALL write exactly one `console.log` line with `msg` `alarm_state_ignored` and the keys `eventId`, `alarmName`, `state` and `previousState`, using the Absent_Marker for each missing value and keeping the key.

### Requirement 4: Identity fields and malformed input

**User Story:** As a core developer, I want stable identity fields and a safe reaction to malformed input, so that duplicate deliveries are recognised and a bad event never loops.

#### Acceptance Criteria

1. THE CloudWatch_Adapter SHALL set the contract schema version, `eventId` to the top-level `id`, `dedupKey` to the Alarm_ARN, `source.kind` to `cloudwatch-alarm` and `source.ref` to the Alarm_ARN, each with no change to case, whitespace or characters.
2. IF the `source` is not `aws.cloudwatch`, or the `detail-type` is not "CloudWatch Alarm State Change", or the `id` is absent or empty, or the Alarm_ARN is absent, empty or only whitespace, or the `detail` object is absent, THEN THE CloudWatch_Adapter SHALL write exactly one `console.error` line naming the missing or wrong item and the source `id` (or the Absent_Marker), send no request and return without throwing.
3. IF the `id` or the Alarm_ARN would produce a value that fails the contract schema, THEN THE CloudWatch_Adapter SHALL handle it under Requirement 7.

### Requirement 5: Timestamp in UTC

**User Story:** As an on-call engineer, I want the true state-change time on every event, so that MTTA and MTTR start at the alarm and not at the adapter run.

#### Acceptance Criteria

1. THE CloudWatch_Adapter SHALL derive `occurredAt` from `detail.state.timestamp` and not from the clock time of the adapter run, converting a numeric offset (with or without a colon) or `Z` to an RFC 3339 UTC string ending in `Z` that denotes the same instant.
2. IF `detail.state.timestamp` is missing, not a string, empty or unparseable, THEN THE CloudWatch_Adapter SHALL derive `occurredAt` from the Event_Time alone, so that a retried invocation gives the same value, and write exactly one `console.warn` line that names the fallback and carries `eventId`.
3. IF both timestamps are missing or unparseable, THEN THE CloudWatch_Adapter SHALL write exactly one `console.error` line naming the unparseable timestamps with `eventId`, send no request and return without throwing.

### Requirement 6: Summary and display-only details

**User Story:** As a control room user, I want a short plain-English summary and source context without personal data, so that The Operator can read it aloud and the UI can show it.

#### Acceptance Criteria

1. THE CloudWatch_Adapter SHALL clean summary text by replacing control characters with spaces, removing `<` and `>`, collapsing whitespace, trimming, and cutting to at most 140 characters without splitting a surrogate pair, for open and resolve events alike and without adding SSML or other markup.
2. THE CloudWatch_Adapter SHALL build `summary` from the cleaned `detail.configuration.description`, and from the cleaned `detail.alarmName` when the description is absent, not a string or empty after cleaning.
3. IF both cleaned sources are empty or absent, THEN THE CloudWatch_Adapter SHALL write exactly one `console.error` line with `eventId`, send no request and return without throwing.
4. THE CloudWatch_Adapter SHALL set `details` to an object with exactly the keys `alarmName` (from `detail.alarmName`), `region` (from the top-level `region`) and `reason` (from `detail.state.reason`) and copy no other field into it.
5. IF a `details` source value is absent, not a string or empty, THEN THE CloudWatch_Adapter SHALL omit that key, using an empty object when all three are omitted.
6. IF the `reason` is longer than 500 characters, THEN THE CloudWatch_Adapter SHALL truncate it to 500 characters or fewer.

### Requirement 7: Validated and signed delivery

**User Story:** As a core developer, I want every outgoing event checked and sent over an IAM-protected endpoint, so that only valid events from the adapter open incidents.

#### Acceptance Criteria

1. WHEN the CloudWatch_Adapter has built an Incident_Event, THE CloudWatch_Adapter SHALL validate it against the contract schema before any request.
2. IF validation reports errors, THEN THE CloudWatch_Adapter SHALL write exactly one `console.error` line with `eventId` and the validation errors, send no request and return without throwing, because a retry cannot fix an adapter bug.
3. WHEN the Incident_Event is valid, THE CloudWatch_Adapter SHALL POST it as JSON to INGEST_URL, signing every Attempt with AWS Signature Version 4 for `execute-api`, with a fresh signature and credentials from the Lambda execution role.
4. IF an Attempt has not completed within 5 s, THEN THE CloudWatch_Adapter SHALL abort it and treat it as a network error.
5. IF an Attempt cannot be signed because credentials or Region are unavailable, THEN THE CloudWatch_Adapter SHALL send no request for that Attempt and treat it as a Retryable_Failure.
6. WHEN a response is a redirect, THE CloudWatch_Adapter SHALL not follow it, so that the signed request is never re-sent to another URL.

### Requirement 8: Retry semantics

**User Story:** As an operator, I want a transient failure retried once in-process and a permanent failure not retried, so that no page is lost to a short blip and no bad event loops.

#### Acceptance Criteria

1. WHEN an Attempt ends in HTTP 2xx, THE CloudWatch_Adapter SHALL make no further Attempt, write exactly one `console.log` line with `msg` `incident_event_sent` and the keys `eventId`, `action`, `dedupKey` and `status`, and return without throwing.
2. WHEN an Attempt ends in a Retryable_Failure and fewer than 2 Attempts were made, THE CloudWatch_Adapter SHALL write one `console.warn` line with `msg` `incident_event_retry` and the keys `eventId`, `attempt` (1 or 2) and `reason` (`http_<status>`, `timeout`, `network_error` or `signing_error`), wait 1000 ms and make the next Attempt.
3. WHEN the second Attempt ends in a Retryable_Failure, THE CloudWatch_Adapter SHALL write one `console.error` line with `msg` `incident_event_failed` and the same keys as criterion 2, and SHALL throw so that Lambda retries and the failure destination receives the event.
4. WHEN an Attempt ends in HTTP 400 or 413, or in a status that is not 2xx, 4xx or 5xx, THE CloudWatch_Adapter SHALL make no further Attempt, write one `console.error` line with `msg` `incident_event_rejected` and the keys `eventId`, `status` and `body` (the untrusted response text cut to 500 characters), and return without throwing.
5. WHEN an Attempt ends in a Retryable_Failure, THE CloudWatch_Adapter SHALL write no `incident_event_sent` or `incident_event_rejected` line for that Attempt, so that one invocation writes at most one `incident_event_sent` line.
6. WHEN a second Attempt or a repeated invocation sends the same event, THE CloudWatch_Adapter SHALL send identical `eventId`, `occurredAt` and every other field.

### Requirement 9: Ingest endpoint

**User Story:** As a core developer, I want the endpoint to reject bad events at the door and log accepted ones, so that the core only sees valid Incident_Events and M2 can be checked by `scripts/golden-path`.

#### Acceptance Criteria

1. WHEN the Ingest_Stub receives a body of at most 256 KB (262,144 bytes) after decoding that is a valid Incident_Event, THE Ingest_Stub SHALL run its `accept` step (defined by spec `escalation-engine`) and respond 202 with `{"accepted":true,"eventId":"<eventId>"}`.
2. WHERE the request marks the body as base64, THE Ingest_Stub SHALL decode it before parsing.
3. IF the body is missing, empty or not valid JSON, THEN THE Ingest_Stub SHALL respond 400 with `{"accepted":false,"errors":[{"message":"body is not valid JSON"}]}`.
4. IF the body is valid JSON but fails the contract schema, THEN THE Ingest_Stub SHALL respond 400 with `{"accepted":false,"errors":[...]}` listing at most 50 errors, each with `instancePath`, `keyword`, `message` and `params`.
5. IF the base64 body cannot be decoded, or the decoded body exceeds 256 KB, THEN THE Ingest_Stub SHALL respond 400 with one error whose message says the body is not valid base64 or is too large, without parsing it.
6. IF the Ingest_Stub responds 400, THEN THE Ingest_Stub SHALL not run the accept step, SHALL include no request body or `summary` value in the response, and SHALL write exactly one `console.warn` line with `msg` `incident_event_invalid` carrying the count of validation errors and no part of the body.
7. IF the accept step rejects or throws, THEN THE Ingest_Stub SHALL respond 500 with `{"accepted":false,"errors":[{"message":"internal error"}]}` and write exactly one `console.error` line carrying `eventId` and an error name.
8. WHEN the accept step has completed, THE Ingest_Stub SHALL write exactly one `console.log` line with exactly the keys `msg` (`incident_event_received`), `eventId`, `action`, `dedupKey` and, for an open event only, `level` (the incident level, no `null` on resolve), and no such line on any 400 or 500.
9. THE Ingest_Stub SHALL set `Content-Type: application/json` on every response (202, 400 and 500).

### Requirement 10: Configuration, core independence and logging

**User Story:** As the owner, I want a core that works for any alarm, needs no secrets and logs without personal data, so that Sirenus stays a real tool and one event can be traced through both handlers.

#### Acceptance Criteria

1. THE CloudWatch_Adapter SHALL read INGEST_URL as its only required configuration, THE Ingest_Stub SHALL read only the configuration its `accept` step needs, as defined by spec `escalation-engine`, and neither SHALL read a phone number, Connect identifier or secret.
2. IF INGEST_URL is missing, empty or only whitespace, THEN THE CloudWatch_Adapter SHALL fail at cold start with an error that names INGEST_URL, send no request and use no default.
3. THE Ingest_Stub SHALL write no `summary` or `details` to any log.
4. WHEN an Alarm_State_Change_Event arrives from any alarm name, account or Region, THE CloudWatch_Adapter SHALL apply the same mapping rules, and THE services code SHALL depend on nothing under `demo-harness/` or `infra/demo/`.
5. THE CloudWatch_Adapter and the Ingest_Stub SHALL write each Log_Line with a non-empty `msg` of at most 500 characters, carry severity by console method, and use the `level` key only for the incident level in `incident_event_received`.
6. THE CloudWatch_Adapter and the Ingest_Stub SHALL write the `msg` values `incident_event_received`, `incident_event_sent`, `alarm_state_ignored`, `incident_event_rejected`, `incident_event_retry`, `incident_event_failed` and `incident_event_invalid` exactly as written, because `scripts/golden-path` counts them.
7. WHEN a Log_Line relates to an Incident_Event, THE handler SHALL carry that event's `eventId`, and each handler SHALL write at least one such line per processed event.
8. THE CloudWatch_Adapter and the Ingest_Stub SHALL write no PII, signed header, credential or full Alarm_State_Change_Event to any log, and IF a handler fails while processing an event, THEN THE handler SHALL write one `console.error` line that names the failed step without them.
