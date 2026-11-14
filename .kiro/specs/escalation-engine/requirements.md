# Requirements Document

## Introduction

Module M3 Escalation. The Escalation_Engine turns an Incident_Event into an Incident, pages the primary tier, escalates to the secondary tier when nobody acks, and stops when someone acks or the alarm resolves. Every step writes one Timeline_Event. The Engine replaces the body of the Ingest_Stub `accept` step defined in spec `escalation-adapter` (Requirement 9); the route, authentication, status codes, validation and the `incident_event_received` line stay as specified there. The event shape comes only from `contracts/incident-event/v0`; its Levels and Dedup and ordering sections apply and are not restated. The light and the call are stubs that only write a Timeline_Event; real telephony (M4) and hardware (M6) replace the stub bodies. Out of scope: Connect, Polly, IoT, firmware, Telegram, WebSocket push, the control room, the read API, rotations, overrides, multiple teams, RBAC, SMS, inbound calls, level 1 Whisper paging, autopsy and drill scoring.

## Glossary

- **Escalation_Engine**: The M3 code behind `accept`, the Ack_API and the Workflow.
- **Incident_Event**: The document defined by `contracts/incident-event/v0`.
- **Incident**: One record opened by a page and closed when its alarm returns to OK, with a core-assigned Incident_Id.
- **Ingest_Stub**: The ingest route and `accept` step, as defined in `escalation-adapter`.
- **CloudWatch_Adapter**: The CloudWatch alert adapter, as defined in `escalation-adapter`.
- **Incident_Id**: The unique identifier of an Incident, usable as a Workflow execution name.
- **Workflow**: The Step Functions Standard execution that runs the escalation for one Incident.
- **Level**: Severity 0 to 3 as defined by the contract README. Never used for Tier.
- **Tier**: The on-call position: tier 1 primary, tier 2 secondary.
- **Roster**: The static list of on-call entries, one per Tier.
- **Tier_Wait**: The configured number of seconds the Workflow waits for an ack at one Tier.
- **Ack_API**: The single HTTP endpoint that records an ack.
- **Ack_Channel**: How an ack arrived: `web` or `phone`.
- **Timeline_Event**: One append-only item of an Incident, of type `opened`, `light_set`, `call_requested`, `acked`, `escalated`, `unacknowledged` or `closed`.
- **Terminal_Event**: A `closed` Timeline_Event.
- **PII**: Phone numbers and other on-call contact data. Names and roles are not PII here.

## Requirements

### Requirement 1: Open one incident per page

**User Story:** As an on-call engineer, I want a level 2 open event to start exactly one incident, so that the primary is paged once.

#### Acceptance Criteria

1. WHEN the Escalation_Engine accepts an open Incident_Event of level 2 and no Incident is open for its `dedupKey`, THE Escalation_Engine SHALL create one Incident with a new Incident_Id, start one Workflow execution for it and write an `opened` Timeline_Event.
2. THE Escalation_Engine SHALL assign each Incident_Id as unique, 1 to 80 characters long, using only letters, digits, `-` and `_`.
3. WHEN a Workflow starts for an Incident of level 2, THE Workflow SHALL write one `light_set` Timeline_Event at level 2 and, WHEN the Roster has an entry for tier 1, one `call_requested` Timeline_Event for tier 1.
4. IF an open Incident_Event has level 1, THEN THE Escalation_Engine SHALL create no Incident, start no Workflow execution, request no call and answer as accepted.
5. THE Escalation_Engine SHALL store each Incident and its Timeline_Events in one table, with the Incident_Id as partition key and one item per Timeline_Event.
6. WHEN the Escalation_Engine creates an Incident, THE Escalation_Engine SHALL store the `eventId`, `dedupKey`, `occurredAt`, `summary` and level of the opening Incident_Event on the Incident and add no field to the Incident_Event.

### Requirement 2: No duplicate incidents and ordering guards

**User Story:** As an on-call engineer, I want repeated and out-of-order events to be harmless, so that nobody is paged twice and no zombie incident stays open.

#### Acceptance Criteria

1. IF an open Incident_Event arrives for a `dedupKey` that already has an open Incident whose Workflow execution has started, THEN THE Escalation_Engine SHALL create no Incident, start no Workflow execution and write no Timeline_Event, whether its level is the same or lower.
2. IF an Incident_Event repeats an `eventId` that is processed, meaning its Incident is written and its Workflow execution has started, THEN THE Escalation_Engine SHALL change no stored data, start no Workflow execution and answer the sender as accepted.
3. WHEN two open Incident_Events for the same `dedupKey` arrive concurrently and no Incident is open for it, THE Escalation_Engine SHALL create exactly one Incident and start exactly one Workflow execution, and answer the sender as accepted for both events.
4. IF a resolve Incident_Event has an `occurredAt` earlier than the `occurredAt` of the open Incident for its `dedupKey`, THEN THE Escalation_Engine SHALL leave that Incident open, write no Timeline_Event and answer the sender as accepted.
5. WHEN a resolve Incident_Event is processed, THE Escalation_Engine SHALL record its `occurredAt` as the last resolve time of its `dedupKey`, replacing a recorded time only if the new `occurredAt` is later.
6. IF an open Incident_Event has an `occurredAt` earlier than the recorded last resolve time of its `dedupKey`, THEN THE Escalation_Engine SHALL create no Incident, start no Workflow execution and answer the sender as accepted.
7. IF a resolve Incident_Event arrives for a `dedupKey` with no open Incident, THEN THE Escalation_Engine SHALL change no Incident, write no Timeline_Event and answer the sender as accepted.
8. WHEN an open Incident_Event arrives for a `dedupKey` whose latest Incident is closed and whose `occurredAt` is not earlier than the recorded last resolve time, THE Escalation_Engine SHALL open a new Incident.
9. IF an open Incident_Event repeats an `eventId` or a `dedupKey` whose Incident is written but has no started Workflow execution, THEN THE Escalation_Engine SHALL start that Workflow execution, keyed by the Incident_Id, and create no second Incident.

### Requirement 3: Durable before acceptance

**User Story:** As a core developer, I want an event acknowledged to the adapter only once it is safely stored and running, so that a retry never loses a page or doubles it.

#### Acceptance Criteria

1. WHEN the Incident has been written and its Workflow execution has started, THE Escalation_Engine SHALL let `accept` complete, so that the Ingest_Stub answers 202.
2. IF writing the Incident fails, or starting the Workflow execution fails, THEN THE Escalation_Engine SHALL let `accept` fail, so that the Ingest_Stub answers 500 as in `escalation-adapter` 9.7.
3. IF `accept` failed after the Incident was written but before the Workflow execution started, THEN THE Escalation_Engine SHALL keep the stored Incident unchanged, so that a retry can start the Workflow execution as in 2.9.
4. WHEN an Incident_Event is retried with the same `eventId` after a failed `accept`, THE Escalation_Engine SHALL end with exactly one Incident and exactly one Workflow execution for it.
5. WHEN the Workflow execution for an Incident already exists, THE Escalation_Engine SHALL treat starting it again as success, with no second execution created.

### Requirement 4: Escalate from tier 1 to tier 2

**User Story:** As an on-call engineer, I want the secondary called when the primary does not answer, so that the incident always reaches a person.

#### Acceptance Criteria

1. WHEN a tier 1 `call_requested` Timeline_Event is written, THE Workflow SHALL wait for an ack for at most the tier 1 Tier_Wait, measured in seconds from that event.
2. WHEN the tier 1 Tier_Wait ends without an ack, THE Workflow SHALL write an `escalated` Timeline_Event first, then raise the Incident to level 3, then write a `light_set` Timeline_Event at level 3 and, WHEN the Roster has an entry for tier 2, a `call_requested` Timeline_Event for tier 2, in either order.
3. WHEN the tier 2 `call_requested` Timeline_Event is written, THE Workflow SHALL wait for an ack for at most the tier 2 Tier_Wait, measured in seconds from that event.
4. WHEN the tier 2 Tier_Wait ends without an ack, THE Workflow SHALL write one `unacknowledged` Timeline_Event and keep the Incident open at level 3 until the Incident resolves.
5. WHEN an ack is recorded while a Tier_Wait is live, THE Workflow SHALL write no `escalated` or `unacknowledged` Timeline_Event for that wait and request no further call after the `acked` Timeline_Event.
6. THE Escalation_Engine SHALL read both Tier_Waits from configuration as positive whole numbers of seconds, and apply each value exactly as configured, with no randomness or jitter.
7. IF a Tier_Wait value is missing or is not a positive whole number, THEN THE Escalation_Engine SHALL start no Workflow execution, write no call request and let `accept` fail.
8. THE Workflow SHALL start no tier 3 and SHALL repeat no call round.

### Requirement 5: Ack through one API

**User Story:** As an on-call engineer, I want one ack path for phone, web and virtual phone, so that an ack always behaves the same.

#### Acceptance Criteria

1. WHEN the Ack_API receives a request with an Incident_Id and an Ack_Channel of `web` or `phone` for an open Incident that is waiting for an ack, or that already has an `unacknowledged` Timeline_Event, THE Ack_API SHALL derive the Tier from the Incident's current wait (tier 2 after `unacknowledged`), write one `acked` Timeline_Event with the on-call name, Tier, Ack_Channel and time, stop the wait for that Tier if one is live, and keep the Incident at level 3 until it resolves.
2. THE Ack_API SHALL NOT include the wait handle of the Incident in any response.
3. IF the Incident_Id names no known Incident, THEN THE Ack_API SHALL answer not found and write no Timeline_Event.
4. IF the Incident was already acked, whether it is still open or already closed, THEN THE Ack_API SHALL answer "already acked" with the first ack's Tier and Ack_Channel and write no Timeline_Event.
5. IF the Incident is closed and was never acked, or no wait is live between the `escalated` and the tier 2 `call_requested` Timeline_Events, THEN THE Ack_API SHALL answer that the Incident is not waiting for an ack and write no Timeline_Event; an acked and then closed Incident gets the "already acked" answer of 5.4.
6. IF an ack and the end of a Tier_Wait happen at the same time, THEN THE Escalation_Engine SHALL record exactly one outcome for that wait: either one `acked` Timeline_Event, or one `escalated` or `unacknowledged` Timeline_Event, never both.
7. WHEN two acks for one Incident arrive at the same time, THE Ack_API SHALL write one `acked` Timeline_Event and answer "already acked" to the other.
8. IF a request has an Ack_Channel other than `web` or `phone`, or has no Incident_Id, THEN THE Ack_API SHALL answer a client error and write no Timeline_Event.
9. THE Ack_API SHALL accept IAM-signed callers only and reject all other callers.

### Requirement 6: Close on resolve

**User Story:** As an on-call engineer, I want a resolved alarm to close the incident from any state, so that the light turns green and no one is called afterwards.

#### Acceptance Criteria

1. WHEN a resolve Incident_Event passes the ordering guard for an open Incident, in any of the states waiting on tier 1, waiting on tier 2, acked or unacknowledged, THE Escalation_Engine SHALL write one `light_set` Timeline_Event at level 0 and then one `closed` Timeline_Event as the last item of the Incident.
2. WHEN an Incident is closed, THE Escalation_Engine SHALL write no `call_requested` or `escalated` Timeline_Event after the Terminal_Event.
3. IF a resolve arrives while an ack or a Tier_Wait end is being processed for the same Incident, THEN THE Escalation_Engine SHALL write exactly one `light_set` at level 0 followed by exactly one Terminal_Event, and no `call_requested` or `escalated` Timeline_Event after it.
4. WHEN an Incident is closed, THE Escalation_Engine SHALL end its Workflow execution.
5. WHEN a resolve Incident_Event is received for an already closed Incident, THE Escalation_Engine SHALL write no second Terminal_Event and no second `light_set` Timeline_Event.
6. IF a resolve Incident_Event fails the ordering guard, THEN THE Escalation_Engine SHALL leave the Incident open and write no `closed` Timeline_Event.

### Requirement 7: Timeline

**User Story:** As a control room user, I want one ordered story per incident, so that the screen, the script and the autopsy read the same facts.

#### Acceptance Criteria

1. WHEN the Escalation_Engine records a Timeline_Event, THE Escalation_Engine SHALL write it as a new item and update or delete no existing Timeline_Event item of that Incident; the Incident item itself may be updated.
2. WHEN the Escalation_Engine records a Timeline_Event, THE Escalation_Engine SHALL give it a sequence number strictly greater than that of every earlier Timeline_Event of the same Incident, so that reading by sequence number returns the events in the order they were written.
3. WHEN an Incident follows any branch (ack at tier 1, ack at tier 2, or no ack), THE Escalation_Engine SHALL number its Timeline_Events in steps of 1 starting at 1, with no gap.
4. WHEN an Incident is opened, THE Escalation_Engine SHALL write the `opened` Timeline_Event with sequence number 1.
5. WHEN an Incident is closed, THE Escalation_Engine SHALL write the `closed` Timeline_Event as the highest-numbered item and write no Timeline_Event for that Incident after it.
6. THE Escalation_Engine SHALL give each Timeline_Event its type, Incident_Id and time, plus the data its type needs: Level for `light_set`; Tier, on-call name and role for `call_requested` and `acked`; Ack_Channel for `acked`.
7. IF a Timeline_Event write is repeated by a retry, THEN THE Escalation_Engine SHALL leave exactly one item for that event, with the same sequence number and content as the first write.
8. THE design.md SHALL propose the Timeline_Event shape for the owner to promote to `contracts/timeline-event`.

### Requirement 8: Roster and PII

**User Story:** As the owner, I want phone numbers kept out of everything the core stores or shows, so that a leak of data or logs exposes no contact data.

#### Acceptance Criteria

1. WHEN the Workflow reaches a Tier, THE Escalation_Engine SHALL read the on-call entry for that Tier from the Roster, each entry holding a name, a role, a Tier and the name of the secret parameter that holds the phone number.
2. THE Escalation_Engine SHALL write no phone number to the table, a Timeline_Event, the Workflow input, a log line or an API response.
3. WHERE the call step is a stub, THE call step SHALL write one `call_requested` Timeline_Event per Tier reached that has a Roster entry and read no phone number from the secret store.
4. IF the Roster has no entry for a Tier, THEN THE Workflow SHALL write no `call_requested` Timeline_Event for that Tier, treat its wait as ended without an ack (4.2 for tier 1, 4.4 for tier 2), and end the Tier step without an unhandled error.

### Requirement 9: Waits, independence and logging

**User Story:** As the owner, I want a core that is configured, not hard-coded, and works for any alert source, so that Sirenus stays a real tool.

#### Acceptance Criteria

1. WHEN valid Incident_Events are posted to the Ingest_Stub without the CloudWatch_Adapter or the demo, THE Escalation_Engine SHALL open, escalate and close Incidents as specified in requirements 1 to 8.
2. THE Escalation_Engine SHALL depend on nothing under `demo-harness/` or `infra/demo/` and contain no demo alarm name.
3. THE Escalation_Engine SHALL keep the `escalation-adapter` 10.6 `msg` values unchanged and list every new `msg` value in design.md.
4. THE Escalation_Engine SHALL write log lines under `escalation-adapter` 10.5 and 10.8, and include no `summary`, `details` or PII in them.
5. THE Escalation_Engine SHALL use "level" only for severity (0 to 3) and "tier" only for the on-call position in every name it exposes.
