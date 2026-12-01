# Requirements Document

## Introduction

Module M7 Control room. The Control_Room gives the on-call person one web screen that shows what Sirenus knows, live, and lets them ack from it. It has three screens (Overview, Incident, Incident review) and reads everything through a thin backend; the browser never calls DynamoDB, CloudWatch or CloudTrail. Golden path steps 2 to 7 are in `.kiro/steering/product.md`. Fixing the cause is the client's job: Sirenus shows facts and takes the ack. Sirenus is open source, one account, one shared state, so one demo account is used by several people on several devices at once.

The incident event shape comes only from `contracts/incident-event/v0` and the Timeline_Event shape from `escalation-engine` design "Proposed Timeline_Event shape"; neither is restated or extended. `escalation-engine` is not edited; its items changed here are listed at the end. Out of scope: tenants, sign-up, cross-account roles, drill labels (M8), Autopsy content (M9), drawing the light, the light window and the light channel (spec `virtual-light`), runbooks and any remediation control, search, filters beyond open and closed, charts beyond averages, push notifications, roster editing, logs of another account or region, X-Ray, metric graphs, all Terraform.

## Glossary

- **Control_Room**: The web app, the read and context backend, and the realtime push, together.
- **Web_App**: The static React front end.
- **Read_API**: The backend that lists incidents, returns one incident with its timeline, and returns review metrics.
- **Context_API**: The backend that returns logs and CloudTrail for one incident.
- **Push**: The backend that sends each new Timeline_Event to every open Socket.
- **Socket**: One browser WebSocket connection.
- **Operator_User**: A signed-in Cognito user. All users have the same rights: view everything and ack.
- **Demo_User**: An Operator_User in the Cognito group `demo`; the account is shared by many devices.
- **Data_Source**: The one interface through which the screens read incidents, timelines and context, and send acks.
- **Alarm_Tag**: The alarm tag `sirenus:logs`, whose value is a log group name prefix.
- **Window**: The time range of the Context_API: from 15 minutes before the incident's `occurredAt` to its close time, or now while open.
- **Open_Incident**, **Closed_Incident**: An Incident whose stored status is open, or closed. The status is the only definition of open and closed.
- **Light_Level**: The light level stored on the Incident, as added by `beacon-firmware`; it equals the level of the last `light_set` Timeline_Event.
- **Virtual_Light**, **Display_State**, **Light_Window**, **Light_Channel**, **State_Message**, **Hello_Message**: As in spec `virtual-light`.
- **MTTA**, **MTTR**: As in `.kiro/steering/product.md`.
- **Ack_API**, **Incident**, **Level**, **Tier**, **Tier_Wait**, **Timeline_Event**, **Ack_Channel**, **PII**: As in `escalation-engine`.

## Requirements

### Requirement 1: Sign in

**User Story:** As an on-call engineer, I want to sign in once, so that only invited people see incidents.

#### Acceptance Criteria

1. WHEN a visitor without a session opens a Control_Room page, THE Web_App SHALL redirect the visitor to the Cognito sign-in using authorization code with PKCE.
2. WHEN sign-in completes, THE Web_App SHALL keep the access token and the refresh token in memory only and write neither to browser storage.
3. WHEN the access token is about to expire, THE Web_App SHALL renew it silently with the refresh token and keep the current screen.
4. THE Web_App SHALL send the access token on every Read_API, Context_API and Ack_API request.
5. THE Control_Room SHALL treat every Operator_User with the same rights.
6. WHILE several devices are signed in to the same Operator_User, THE Control_Room SHALL serve each device independently.
7. IF the renewal fails, THEN THE Web_App SHALL keep the current screen and its data, show a notice that sign-in is needed, and send the Operator_User to sign in only when the Operator_User chooses to.

### Requirement 2: Runtime configuration

**User Story:** As the owner, I want one build to run in any account, so that a clone deploys without a rebuild.

#### Acceptance Criteria

1. WHEN the Web_App starts, THE Web_App SHALL read its endpoints, Cognito identifiers and Tier_Wait seconds from `/config.json` before any other request.
2. IF `/config.json` is missing or invalid, THEN THE Web_App SHALL show one configuration error screen and make no other request.
3. THE Web_App SHALL take both Tier_Wait seconds from the configuration and hard-code neither.
4. WHERE a local `config.json` is present in development, THE Web_App SHALL use it.

### Requirement 3: List incidents

**User Story:** As an on-call engineer, I want the open and recent incidents listed, so that I see what is burning.

#### Acceptance Criteria

1. WHEN the Read_API receives a list request with status `open` or `closed`, THE Read_API SHALL return Incidents of that status, newest first by `occurredAt`.
2. WHEN a list request carries a `limit`, THE Read_API SHALL return at most that many Incidents.
3. IF a list request has a status other than `open` or `closed`, or a `limit` that is not a whole number from 1 to 50, THEN THE Read_API SHALL answer a client error.
4. THE Read_API SHALL leave out Incidents that have no list attributes (written before this spec).
5. THE Read_API SHALL return no phone number and no secret parameter name.
6. WHEN the Read_API filters by status after reading a page of the list, THE Read_API SHALL keep reading following pages until `limit` Incidents are found, the list ends or the page cap of 3.8 is reached.
7. THE Read_API SHALL return the Light_Level of each Incident it lists or returns, and none for an Incident that has no Light_Level.
8. THE Read_API SHALL read at most 5 index pages per list request.
9. IF the page cap is reached before `limit` Incidents are found and before the list ends, THEN THE Read_API SHALL return the Incidents found with an incomplete flag.
10. WHEN the Read_API reads an index page, THE Read_API SHALL read a full DynamoDB page and set no per-page item limit smaller than that, so the 5 pages of 3.8 cover thousands of Incidents and the flag of 3.9 is raised only in unusual cases.

### Requirement 4: One incident with its timeline

**User Story:** As an on-call engineer, I want one incident with its full story, so that I see who was called and when.

#### Acceptance Criteria

1. WHEN the Read_API receives a request for a known Incident, THE Read_API SHALL return the Incident and its Timeline_Events in `seq` order.
2. IF the Incident_Id names no known Incident, THEN THE Read_API SHALL answer not found.
3. THE Read_API SHALL return Timeline_Events as stored, with no added field.
4. IF the Incident_Id does not have the format of `escalation-engine` 1.2, THEN THE Read_API SHALL answer a client error.

### Requirement 5: Review metrics

**User Story:** As an on-call engineer, I want MTTA and MTTR per closed incident, so that I can judge response.

#### Acceptance Criteria

1. WHEN the Read_API receives a review request, THE Read_API SHALL return the last N Closed_Incidents with their metrics, where N defaults to 20 and is at most 50, reading pages as in 3.6.
2. THE Read_API SHALL compute MTTA as the first `acked` time minus the `opened` source time, and no MTTA when the Incident was never acked.
3. THE Read_API SHALL compute MTTR as the `closed` source time minus the `opened` source time.
4. THE Read_API SHALL count the `escalated` Timeline_Events as the escalation count.
5. THE Read_API SHALL return the Ack_Channel and Tier of the first `acked` Timeline_Event.
6. THE Read_API SHALL return the average MTTA over Incidents that have one and the average MTTR over all returned Incidents.
7. THE Read_API SHALL exclude Open_Incidents from review.
8. THE Read_API SHALL read the timeline of no Closed_Incident outside the returned N.
9. WHEN the Read_API has computed the metrics of a Closed_Incident, THE Read_API SHALL reuse them for later review requests without reading its timeline again.

### Requirement 6: Logs context

**User Story:** As an on-call engineer, I want the error lines around the alarm, so that I see the cause without the AWS Console.

#### Acceptance Criteria

1. WHEN the Context_API serves an Incident whose `source.kind` is `cloudwatch-alarm`, THE Context_API SHALL read the Alarm_Tag of the alarm in `source.ref`.
2. WHEN the Alarm_Tag names a prefix that matches log groups, THE Context_API SHALL search at most 50 matching groups over the Window for error lines, newest first, at most 50 lines.
3. THE Context_API SHALL run one fixed search that no request input can change.
4. IF the search is not complete within 8 seconds, THEN THE Context_API SHALL return the lines found with a status that says the result is partial.
5. IF the Incident has no Alarm_Tag, another `source.kind`, no matching log group or a `source.ref` that is not an alarm ARN, THEN THE Context_API SHALL return no logs section and no error.
6. IF `source.ref` names another account or another region than the one running the Control_Room, THEN THE Context_API SHALL return no logs and no CloudTrail section, with the reason "other account".
7. WHEN the logs section fails, THE Context_API SHALL return its own error status and still return the CloudTrail section.
8. IF the Incident_Id names no known Incident, THEN THE Context_API SHALL answer not found.
9. IF the Incident_Id does not have the format of `escalation-engine` 1.2, THEN THE Context_API SHALL answer a client error and read nothing.

### Requirement 7: CloudTrail context

**User Story:** As an on-call engineer, I want recent changes to the account, so that I can see what changed before the alarm.

#### Acceptance Criteria

1. WHEN the Context_API serves an Incident, THE Context_API SHALL return at most 50 CloudTrail write events over the Window.
2. THE Context_API SHALL return only the time, event name, event source, resource names and a short actor name (role or user name) of each event.
3. THE Context_API SHALL return no source IP, access key, user agent, request or response parameters, full ARN or raw event.
4. IF CloudTrail throttles the lookup, THEN THE Context_API SHALL return the CloudTrail section with an error status and still return the logs section.
5. WHERE `source.kind` has no log reader, THE Context_API SHALL return the CloudTrail section only.

### Requirement 8: Context cache

**User Story:** As the owner, I want ten devices on one incident to cost one set of AWS calls, so that account limits hold.

#### Acceptance Criteria

1. WHEN the Context_API builds a response, THE Context_API SHALL store the redacted response with its fetch time per Incident.
2. WHILE the Incident is open, THE Context_API SHALL serve the stored response for 30 seconds.
3. WHILE the Incident is closed, THE Context_API SHALL serve a stored response for 7 days only if its fetch time is at least 15 minutes after the close time (CloudTrail lag, 14.5).
4. WHEN a request asks to refresh, THE Context_API SHALL bypass the stored response at most once per 30 seconds per Incident and serve the stored response otherwise.
5. WHEN the Context_API serves a stored response, THE Context_API SHALL return its fetch time.
6. THE Context_API SHALL obtain every AWS client for context from one function, which returns the Context_API's own clients for its own account only.
7. WHEN the Incident is closed and its stored response was fetched less than 15 minutes after the close time, THE Context_API SHALL serve it for at most 30 seconds and then rebuild it.

### Requirement 9: Push timeline events

**User Story:** As an on-call engineer, I want new events to appear without refreshing, so that the ack shows within seconds.

#### Acceptance Criteria

1. WHEN a Socket connects with a valid access token, THE Control_Room SHALL store the connection for at most 2 hours and remove it on disconnect.
2. IF a Socket connects with a missing, expired or invalid access token, or a token that is not an access token of this app, THEN THE Control_Room SHALL refuse the connection.
3. WHEN a new Timeline_Event item is written, THE Push SHALL send it to every stored connection in one message that holds the Timeline_Event unchanged.
4. IF a connection no longer exists, THEN THE Push SHALL delete it and continue with the others.
5. IF sending to one connection fails for another reason, THEN THE Push SHALL log it and still send to the other connections.
6. THE Push SHALL react to new Timeline_Event items only, and not to Incident item changes.

### Requirement 10: Live view consistency

**User Story:** As an on-call engineer, I want a screen that never shows a wrong story, so that I can trust it during an incident.

#### Acceptance Criteria

1. WHEN the Web_App receives a Timeline_Event, THE Web_App SHALL apply it by `seq` and drop an event whose `seq` it already holds.
2. IF a received `seq` skips a number, THEN THE Web_App SHALL refetch that Incident and the open list.
3. WHEN the Socket connects or reconnects, THE Web_App SHALL refetch the open list and every Incident on screen.
4. WHEN the Socket closes, THE Web_App SHALL reconnect after fixed delays that grow in steps and contain no random part.
5. WHILE the Socket is down, THE Web_App SHALL show the offline Display_State of 17.2 and a notice on the screen.
6. WHEN the Web_App receives a Timeline_Event of an Incident it does not know, THE Web_App SHALL refetch the open list.
7. IF the Read_API or the Context_API answers a server error, or the network is lost, THEN THE Web_App SHALL show an error state with a retry action on the affected screen or section and keep the data it already shows.
8. WHEN the Web_App receives a `closed` Timeline_Event, THE Web_App SHALL mark that Incident closed and remove it from the open list.
9. WHEN the Web_App receives a `closed` Timeline_Event, THE Web_App SHALL add that Incident to the closed list.
10. WHEN the Web_App receives a `closed` Timeline_Event, THE Web_App SHALL recompute the current Level, the `data-level` and the Display_State.
11. WHEN the Web_App receives a `light_set` Timeline_Event with level 0 for an Open_Incident, THE Web_App SHALL take level 0 as the Level of that Incident and recompute the current Level, the `data-level` and the Display_State.
12. WHEN the Web_App receives a Socket message whose `kind` is not `timeline`, THE Web_App SHALL ignore the message, show no error and change no state.
13. IF a Socket message is not valid JSON or its shape does not match the push envelope of design "Realtime", THEN THE Web_App SHALL ignore the message, show no error and change no state.

### Requirement 11: Ack from the web

**User Story:** As an on-call engineer, I want to ack from the screen, so that escalation stops when I am at my laptop.

#### Acceptance Criteria

1. WHILE an Incident is open and not acked, THE Web_App SHALL show an Ack button for it.
2. WHEN the Operator_User presses Ack, THE Web_App SHALL send the Incident_Id to the Ack_API route for signed-in users.
3. WHEN the Ack_API receives a request on the route for signed-in users whose body has no `channel` or the `channel` `web`, THE Ack_API SHALL record the Ack_Channel `web` (from virtual-phone).
4. WHEN the `acked` Timeline_Event arrives, THE Web_App SHALL hide the Ack button; the button follows the timeline and not the HTTP reply.
5. IF the Ack_API answers "already acked", THEN THE Web_App SHALL refetch the Incident, then show a calm notice with the time of the `acked` Timeline_Event, and show no error.
6. WHEN several Operator_Users press Ack at once, THE Ack_API SHALL record one `acked` Timeline_Event, as in `escalation-engine` 5.7.
7. WHEN the Ack_API receives a request through the existing IAM route, THE Ack_API SHALL behave as before.
8. WHEN the Ack_API receives a request on the route for signed-in users, THE Ack_API SHALL need only the Incident_Id and accept an optional Tier, and answer no client error for a body without a channel.
9. IF the refetched timeline holds no `acked` Timeline_Event, THEN THE Web_App SHALL show the notice of 11.5 without a time.
10. IF the Ack_API answers that the Incident is not waiting for an ack, THEN THE Web_App SHALL show a neutral notice, refetch the Incident, and show no error.
11. WHILE an Incident is open, has an `unacknowledged` Timeline_Event and has no `acked` Timeline_Event, THE Web_App SHALL show the Ack button, as `escalation-engine` 5.1 accepts that ack.
12. WHEN the Ack_API receives a request on the route for signed-in users whose body has the `channel` `phone`, THE Ack_API SHALL record the Ack_Channel `phone` (from virtual-phone).
13. IF the Ack_API receives a request on the route for signed-in users whose body has any other `channel`, THEN THE Ack_API SHALL answer a client error and write no Timeline_Event, as `escalation-engine` 5.8 (from virtual-phone).

### Requirement 12: Shared demo notice

**User Story:** As a judge on a shared account, I want to be told others share it, so that a changing screen does not confuse me.

#### Acceptance Criteria

1. WHEN a Demo_User signs in, THE Web_App SHALL show a dialog once per browser session that says incidents, acks and the light are shared, with one confirm button.
2. WHILE a Demo_User is signed in, THE Web_App SHALL show a "Demo dùng chung" badge in the header.
3. WHEN an Operator_User outside the group `demo` signs in, THE Web_App SHALL show neither the dialog nor the badge.

### Requirement 13: Overview screen

**User Story:** As an on-call engineer, I want one glance at health, so that I know whether anything is burning.

#### Acceptance Criteria

1. THE Overview SHALL show the health (open incidents or none) and the current Level, which is the highest Light_Level over the Open_Incidents that have one and 0 when no Incident is open.
2. THE Overview SHALL show a static status dot in the beacon colours for the Display_State of 17.3, small and inline (about 24 to 32 px, the size of a status icon) and never as a panel, with no blink, no rotation and no sound (from virtual-light).
3. THE Overview SHALL list Open_Incidents with Level, time open and ack state, and the last few Closed_Incidents.
4. WHILE an Open_Incident waits for an ack, THE Overview SHALL show the ack countdown: the Tier_Wait seconds of that Tier minus the time since the `at` of the latest `call_requested`, measured on the browser clock corrected by its offset to the server time of the latest Read_API reply.
5. IF the countdown reaches zero without a new Timeline_Event, THEN THE Overview SHALL show zero and wait for the escalation event.
6. WHEN the Operator_User selects an incident, THE Web_App SHALL open its Incident screen.
7. IF an Open_Incident has no Light_Level, THEN THE Overview SHALL leave it out of the current Level and show it as no data, and 17.9 gives the Display_State when no Open_Incident has a Level.
8. IF the open list reply is flagged incomplete, THEN THE Overview SHALL show a notice that the list may be incomplete.

### Requirement 14: Incident screen

**User Story:** As an on-call engineer, I want the whole incident on one screen, so that I decide without the AWS Console.

#### Acceptance Criteria

1. THE Incident screen SHALL show the summary, Level, status and `source.kind` of the Incident.
2. THE Incident screen SHALL show a static status dot in the beacon colours for the Display_State of 17.6, small and inline (about 24 to 32 px, the size of a status icon) and never as a panel, with no blink, no rotation and no sound (from virtual-light), and the live timeline.
3. WHEN the Incident screen opens, THE Web_App SHALL request the context once, and request it again only when the Operator_User presses refresh.
4. THE Incident screen SHALL show the log panel only when the logs section exists.
5. THE Incident screen SHALL show the CloudTrail list with a note that CloudTrail can lag several minutes.
6. WHEN a context section carries an error or partial status, THE Incident screen SHALL show that status in that section and render the other sections.
7. THE Incident screen SHALL show `details` as received, collapsed.
8. THE Incident screen SHALL show no runbook, no stop button and no remediation link.

### Requirement 15: Incident review screen

**User Story:** As an on-call engineer, I want past incidents with their numbers, so that I can see how we responded.

#### Acceptance Criteria

1. THE Review screen SHALL list Closed_Incidents with MTTA, MTTR, escalation count and Ack_Channel.
2. THE Review screen SHALL show the average MTTA and MTTR above the list.
3. WHERE an Incident has no ack, THE Review screen SHALL show "no ack" in place of its MTTA.
4. THE Review screen SHALL reserve one empty slot for a later Autopsy and one empty column for a later drill label, and fill neither.

### Requirement 16: Levels and status line

**User Story:** As an on-call engineer, I want the screen to say how bad it is by color and layout, so that I read it at a glance.

#### Acceptance Criteria

1. THE Web_App SHALL set the current Level 0 to 3 on its root element and take colors only from one set of variables per Level.
2. WHEN the Level changes, THE Web_App SHALL change only color, layout and the status line.
3. WHILE the Level is 3, THE Web_App SHALL hide the side panels.
4. THE Web_App SHALL render each Timeline_Event type as one status line from one template per type, all kept in one file with the other UI text.
5. THE Web_App SHALL use Vietnamese for labels and show the incident `summary` as sent.
6. THE Web_App SHALL play no sound and show no motion, except the Virtual_Light's blink and the Light_Window's sound (spec `virtual-light`) (from virtual-light).

### Requirement 17: Light state

**User Story:** As a judge, I want the light to show the true state of the system, so that it never shows a false green.

#### Acceptance Criteria

1. WHILE the Web_App has not yet loaded the open list successfully, THE Control_Room SHALL compute the Display_State no-data.
2. WHILE the open list has loaded successfully at least once and the Socket is down, THE Control_Room SHALL compute the Display_State offline.
3. WHILE the open list is loaded and the Socket is up, THE Control_Room SHALL compute the Display_State as the highest Level over the Open_Incidents that have a Level, and level 0 only when no Incident is open.
4. THE Control_Room SHALL take the Level of each Open_Incident from its `light_set` Timeline_Event with the highest `seq` received.
5. WHILE no `light_set` has been received for an Incident, THE Control_Room SHALL take its Level from the Light_Level of 3.7, and 13.7 applies when it has none.
6. THE Incident screen SHALL use the Display_State of 17.1 and 17.2, and otherwise the Level of that Incident from 17.4 and 17.5.
7. THE Control_Room SHALL use no random timing in computing the Display_State.
8. WHILE the open list has not loaded successfully, THE Control_Room SHALL compute the Display_State no-data, even when the Socket is down.
9. WHEN Open_Incidents exist and none has a Level, THE Control_Room SHALL compute the Display_State no-data.

### Requirement 18: Data source seam

**User Story:** As the owner, I want screens that do not know where data comes from, so that a simulator can replace the backend later.

#### Acceptance Criteria

1. THE screens SHALL read incidents, timelines and context and send acks only through the Data_Source.
2. THE Web_App SHALL ship one Data_Source, which uses the Read_API, Context_API, Ack_API and the Socket.
3. THE screens SHALL render with a Data_Source that needs no Cognito session; the session check SHALL live in the live Data_Source and the route guard.

### Requirement 19: Incident item and independence

**User Story:** As the owner, I want the core to list incidents and know their source, so that the Control_Room works for any alert source.

#### Acceptance Criteria

1. WHEN the Escalation_Engine creates an Incident, THE Escalation_Engine SHALL also store the `source` (`kind`, `ref`) of the opening Incident_Event and the two list attributes that order the list by `occurredAt` then Incident_Id, and add no field to the Incident_Event.
2. WHEN `infra/demo/` and `demo-harness/` are absent, THE Control_Room SHALL show Incidents from events posted to the ingest route, with the log panel hidden.
3. THE Control_Room SHALL depend on nothing under `demo-harness/` or `infra/demo/`.
4. THE Control_Room SHALL keep every existing log `msg` value of `escalation-engine`, and list each new `msg` value in design.md.
5. THE Control_Room SHALL write no phone number, token or `summary` to any log line.

### Requirement 20: Light channel and button

**User Story:** As a judge, I want the light window to follow the control room, so that I can watch it next to the screen.

#### Acceptance Criteria

1. WHEN the Display_State of 17.3 changes, THE Control_Room SHALL send a State_Message on the Light_Channel.
2. WHILE a Control_Room tab is open, THE Control_Room SHALL send a State_Message every 5 seconds.
3. WHEN a Control_Room tab receives a Hello_Message, THE Control_Room SHALL answer at once with a State_Message of its current Display_State.
4. THE Control_Room sidebar SHALL show an "Open virtual light" button that opens the Light_Window as defined in spec `virtual-light`, and hide it when the discovery of spec `virtual-light` finds no light (from virtual-light).
5. IF the browser blocks the popup, THEN THE Web_App SHALL show the blocked-popup notice of spec `virtual-light`.
6. THE Control_Room SHALL send no State_Message with random timing, and use the Light_Channel message format of spec `virtual-light`.
7. WHEN the Control_Room receives a Timeline_Event, THE Control_Room SHALL send a State_Message of its current Display_State.
8. WHEN the Socket changes state, THE Control_Room SHALL send a State_Message.
9. THE Control_Room SHALL drive the 5 second ticks of 20.2 from a Web Worker timer and from no main-thread timer.

## Amended items of `escalation-engine`

- 1.6: amended by 19.1 (adds `source` and the two list attributes to the Incident).
- Design "Data Models", Incident item: gains `source` and the two list attributes; a list index over them is new.
- 5.8: amended by 11.8 for the route for signed-in users only: the body needs the Incident_Id and an optional Tier, and an optional `channel` is `web` or `phone` as 11.3, 11.12 and 11.13 state (from virtual-phone). The request parser of `services/ack-api` accepts that body on that route; the IAM route still requires a channel.
- 5.9: the IAM route is unchanged; 11.2 and 11.3 add a second route for signed-in users that records the Ack_Channel `web` or `phone` as 11.3 and 11.12 state (from virtual-phone).
- 5.4: not amended, by choice. Its answer carries Tier and Ack_Channel only, so the web takes the ack time from the `acked` Timeline_Event after the refetch of 11.5.
- 5.5, 5.6: unchanged; 11.10 relies on them.
- 5.1, 5.7: unchanged; 11.6 and 11.11 rely on them.

## Open questions

1. Should the average MTTA exclude never-acked incidents (assumed here, 5.6) or count them as MTTR?
