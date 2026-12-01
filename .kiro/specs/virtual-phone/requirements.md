# Requirements Document

## Introduction

Module M4 (P5), virtual phone. The Virtual_Phone simulates The Operator's call for judges who have no phone: it rings on `call_requested`, plays the same Script, and takes key 1 (ack) and key 9 (replay) like the Contact_Flow of `voice-operator` (Requirements 4 and 5). It never talks to Amazon Connect. The Phone_Window is a demo-only extra page of the Web_App build, in `web/virtual/phone/` and served at `/virtual/phone/index.html`, with no sign-in; it talks only to the Control_Room through the Phone_Channel, and the Phone_Relay makes every API call with the session of the Control_Room. Input is `docs/briefs/p5-virtual-phone.md`; wireframes are `docs/images/light-phone-wireframes/` (`2c`, `2d`, `2e`). Opening mechanics follow `virtual-light` (Requirements 3, 7 and 10).

No new field in `contracts/incident-event/v0`, no new Ack_Channel value (`escalation-engine` 5.1 already allows `phone`), no new Timeline_Event type. The phone never reads Call_Mode. The Phone_Channel messages have no versioned contract: `.kiro/specs/virtual-phone/examples/` holds one example file per message, and each app tests against its own copy, as in `virtual-light`. Out of scope: a real Connect call in the browser, sign-in in the phone, changing the Script or flow, a mobile layout, notifications, vibration, Nova Sonic. The Audio_Handler route is demo-only (`infra/demo`, plugin rule); its routes and Terraform are requested from Claude Code in `docs/briefs/`, not here.

## Glossary

- **Virtual_Phone**: The simulated handset that rings, plays the Script and reads keys 1 and 9.
- **Phone_Window**: The small browser window, served by the page in `web/virtual/phone/`, that shows the Virtual_Phone.
- **Phone_Url**: The address of the Phone_Window, `/virtual/phone/index.html`.
- **Phone_Flag**: A build-time flag of the Web_App, on only when the page `web/virtual/phone/index.html` exists at build time.
- **Audio_Url**: The address of the Audio_Handler, read from the field `operatorAudioUrl` of the Drill_Config.
- **Phone_Available**: The state where the Phone_Flag is on and the Drill_Config carries a valid Audio_Url.
- **Phone_Channel**: The same-browser, same-origin message path between the Phone_Window and Control_Room tabs.
- **Phone_Relay**: The Control_Room part that answers Phone_Channel requests; one tab holds it at a time.
- **Call_Event**: A Phone_Channel message from the Phone_Relay with a Timeline_Event type, Incident_Id, time, and optionally Tier, on-call name and role.
- **Current_Call**: For open Incidents, the latest `call_requested` with no later `acked`, `escalated`, `unacknowledged` or `closed`.
- **Audio_Handler**: The backend handler that returns the Script audio for the current call of an Incident.
- **Call_Audio**: The Polly speech of the Script, as returned by the Audio_Handler.
- **Replays_Left**: The number of key 9 replays still allowed in one call, starting at 3.
- **Drill_Config**: As in `control-room-drill`.
- **Control_Room**, **Web_App**, **Operator_User**: As in `control-room-ui`.
- **Script**, **Script_Builder**, **Voice_Config**, **Call_Mode**, **Contact_Flow**: As in `voice-operator`.
- **Ack_API**, **Ack_Channel**, **Incident_Id**, **Tier**, **Timeline_Event**: As in `escalation-engine`.

## Requirements

### Requirement 1: Automatic opening

**User Story:** As a judge who does not know the phone exists, I want it to open when I start a drill, so that I see it ring without looking for a button.

#### Acceptance Criteria

1. WHEN the Operator_User submits the Start dialog of `control-room-drill`, THE Web_App SHALL open the Phone_Window as a small popup within the same click handler, before sending the start request.
2. WHEN the Web_App opens the Phone_Window, THE Web_App SHALL bring the Phone_Window to the front of all other browser windows.
3. WHEN the Phone_Window finishes loading, THE Phone_Window SHALL bring itself to the front of all other browser windows.
4. WHEN the Operator_User submits the Start dialog while a Phone_Window is already open, THE Web_App SHALL reuse that window, open no second Phone_Window and not reload it.
5. WHEN the Web_App opens the Phone_Window, THE Web_App SHALL place its right edge against the right edge of the screen area occupied by the Control_Room window.
6. IF the browser blocks the Phone_Window popup, THEN THE Web_App SHALL show a notice containing a link that opens the Phone_Window.
7. IF the browser blocks the Phone_Window popup, THEN THE Web_App SHALL still send the start request and keep the incident running.
8. THE Web_App SHALL open the Phone_Window only in response to a user click, and not on a Socket event, a timer or a page load.
9. IF the drill start request fails after the Phone_Window opened, THEN THE Web_App SHALL keep the Phone_Window open.

### Requirement 2: Open by button

**User Story:** As a judge, I want a button that opens the phone, so that I can bring it back or open it for an incident no drill started.

#### Acceptance Criteria

1. WHILE the Virtual_Phone is Phone_Available, THE Control_Room SHALL show a button "Open virtual phone" in the sidebar, directly below "Open virtual light".
2. IF the Virtual_Phone is not Phone_Available, THEN THE Control_Room SHALL hide the "Open virtual phone" button.
3. WHEN the Operator_User clicks "Open virtual phone" and no Phone_Window is open, THE Web_App SHALL open the Phone_Window.
4. WHEN the Operator_User clicks "Open virtual phone" and a Phone_Window is already open, THE Web_App SHALL reuse that window and open no second one.
5. WHEN the Operator_User clicks "Open virtual phone", THE Web_App SHALL bring the Phone_Window to the front.
6. WHEN the Phone_Window is opened by the button, THE Web_App SHALL show the notice "The virtual phone opened in its own window." for 5 seconds.
7. IF the browser blocks the Phone_Window opened by the button, THEN THE Web_App SHALL show the notice of 1.6 and keep the Control_Room usable.

### Requirement 3: Waiting and ringing

**User Story:** As a judge, I want the phone to ring when The Operator calls, so that I know when to answer.

#### Acceptance Criteria

1. WHILE no call is in progress, THE Phone_Window SHALL show Waiting with "Waiting for The Operator…" (wireframe `2e`).
2. WHEN a Call_Event of type `call_requested` arrives while the Virtual_Phone is Waiting, THE Virtual_Phone SHALL follow that Incident and enter Ringing.
3. IF a Call_Event of type `call_requested` arrives while the Virtual_Phone is neither Waiting nor Missed, THEN THE Virtual_Phone SHALL ignore the event and keep its state and followed Incident.
4. WHILE the Virtual_Phone is Ringing, THE Phone_Window SHALL show "Incoming call", the Tier, and the on-call name and role from the Call_Event (wireframe `2c`).
5. WHILE the Virtual_Phone is Ringing, THE Phone_Window SHALL show a visual ring that does not flash more than 3 times per second.
6. WHERE the browser allows audio playback before a user click, THE Phone_Window SHALL play a ring sound while the Virtual_Phone is Ringing.
7. WHEN the Operator_User clicks Decline, THE Virtual_Phone SHALL hang up, record no ack and show Missed.
8. WHILE the Virtual_Phone is Ringing, THE Virtual_Phone SHALL keep ringing until the call ends by Decline (3.7) or by a Call_Event of type `escalated`, `unacknowledged`, `acked` (5.5) or `closed` for the followed Incident.
9. WHILE the Virtual_Phone is Ringing, THE Virtual_Phone SHALL end the ring on no timer.

### Requirement 4: Answering and keys

**User Story:** As a judge, I want to answer, hear the Script and press 1 or 9, so that I play the on-call.

#### Acceptance Criteria

1. WHEN the Operator_User clicks Answer, THE Virtual_Phone SHALL request the Call_Audio for the Incident and Tier through the Phone_Channel and play it.
2. WHILE the Virtual_Phone is In_Call, THE Phone_Window SHALL show the call timer, the Tier, Replays_Left and the keypad, with keys 1 and 9 marked (wireframe `2d`).
3. WHEN the Operator_User presses 1 while the Virtual_Phone is In_Call, THE Virtual_Phone SHALL send one ack request through the Phone_Channel.
4. WHEN the Operator_User presses 9 while Replays_Left is above 0, THE Virtual_Phone SHALL replay the Call_Audio from the start and reduce Replays_Left by 1.
5. WHEN the Operator_User presses 9 while Replays_Left is 0, THE Virtual_Phone SHALL keep the call and do nothing.
6. WHEN the last replay starts, THE Phone_Window SHALL show "Replay 3 of 3. The call ends after this message." and hang up after the message ends.
7. WHEN the Operator_User presses a key other than 1 or 9, THE Virtual_Phone SHALL keep the call and do nothing.
8. WHEN 8 seconds (`voice-operator` 5.7) pass with no key after the Call_Audio finishes playing, THE Virtual_Phone SHALL hang up, send no ack request and show Missed.
9. IF the Call_Audio does not arrive within 10 seconds or the request fails, THEN THE Phone_Window SHALL show "Audio could not play" and keep the call.

### Requirement 5: Ack result

**User Story:** As a judge, I want to see what my key 1 did, so that I know escalation stopped.

#### Acceptance Criteria

1. WHEN the ack result is `acked` or `already_acked`, THE Phone_Window SHALL show "Acknowledged. Escalation stopped." and "You pressed 1." and hang up.
2. WHEN the ack result is `not_waiting`, THE Phone_Window SHALL show "Too late" and hang up.
3. IF the ack result is `error`, THEN THE Phone_Window SHALL show "Could not acknowledge" with "Use the control room to acknowledge this incident." and hang up.
4. IF no ack result arrives within 10 seconds after key 1, THEN THE Phone_Window SHALL show "Could not acknowledge" with "Use the control room to acknowledge this incident." and hang up.
5. WHEN a Call_Event of type `acked` arrives while the Virtual_Phone is Ringing or In_Call and this phone sent no key 1, THE Virtual_Phone SHALL stop the ring or the audio and show "Acknowledged. Escalation stopped." without "You pressed 1.".
6. WHEN the Phone_Relay receives an Ack_API answer of "acked", "already acked" or "not waiting", THE Phone_Relay SHALL send the result `acked`, `already_acked` or `not_waiting` respectively.
7. IF the Ack_API answers with anything else or the request fails, THEN THE Phone_Relay SHALL send the result `error`.

### Requirement 6: Escalation, tier 2 and close

**User Story:** As a judge, I want the phone to follow the escalation, so that I can play both on-calls.

#### Acceptance Criteria

1. WHEN a Call_Event of type `escalated` arrives for the followed Incident and no key 1 was sent from this phone for the current Tier, THE Virtual_Phone SHALL show Missed with "The Operator is calling the next on-call." within 1 second.
2. WHEN a Call_Event of type `call_requested` arrives for the followed Incident while the Virtual_Phone shows Missed, except as 6.9 states, THE Virtual_Phone SHALL ring for the new Tier.
3. WHEN the Virtual_Phone starts ringing for a new Tier, THE Virtual_Phone SHALL reset Replays_Left to 3.
4. WHEN a Call_Event of type `closed` arrives for the followed Incident, THE Phone_Window SHALL show "Incident closed" with "Back to waiting for the next call." within 1 second.
5. WHEN the Phone_Window shows "Incident closed", THE Phone_Window SHALL return to Waiting and stop following the Incident after 5 seconds.
6. WHILE the Virtual_Phone follows an Incident, THE Virtual_Phone SHALL ignore Call_Events of other Incidents.
7. THE Virtual_Phone SHALL take ring timing, timeouts and words only from the timeline and `voice-operator`, with no random timing.
8. WHEN a Call_Event of type `unacknowledged` (`escalation-engine` 7.4) arrives for the followed Incident and no key 1 was sent from this phone for the current Tier, THE Virtual_Phone SHALL show Missed with "No one answered. The incident stays at level 3." within 1 second.
9. WHILE the Virtual_Phone shows Missed after `unacknowledged` (6.8), THE Virtual_Phone SHALL ignore Call_Events of type `call_requested` and stay Missed until `closed` (6.4).

### Requirement 7: Control room link

**User Story:** As a judge, I want the phone to say when the control room is gone, so that I do not wait for a call that cannot come.

#### Acceptance Criteria

1. WHEN the Phone_Window loads, THE Phone_Window SHALL send a `hello` message through the Phone_Channel.
2. WHEN a Control_Room tab holding the Phone_Relay receives `hello`, THE Phone_Relay SHALL reply through the Phone_Channel within 1 second.
3. IF no reply to `hello` arrives within 5 seconds of the Phone_Window loading, THEN THE Phone_Window SHALL show "Open the control room to receive calls." and stay Waiting.
4. IF no Phone_Channel message from the Phone_Relay arrives for 15 seconds, THEN THE Phone_Window SHALL show "Open the control room to receive calls." and stay Waiting.
5. WHEN a Phone_Channel message from the Phone_Relay arrives while the Phone_Window shows the notice of 7.3 or 7.4, THE Phone_Window SHALL remove that notice within 1 second.
6. WHEN the Control_Room receives a Timeline_Event of type `call_requested`, `acked`, `escalated`, `unacknowledged` or `closed`, THE Phone_Relay SHALL send a Call_Event within 2 seconds of receiving the event.
7. WHILE a Control_Room tab holds the Phone_Relay, THE Phone_Relay SHALL send a Phone_Channel message at least once every 5 seconds.
8. IF the condition of 7.3 or 7.4 occurs while the Virtual_Phone is not Waiting, THEN THE Phone_Window SHALL keep its current call state and show no notice.
9. WHILE the Control_Room tab holding the Phone_Relay is in the background, THE Phone_Relay SHALL keep sending the message of 7.7 every 5 seconds, using the same Web Worker heartbeat as `web/src/light/light-sender.ts`.

### Requirement 8: Phone_Relay and channel boundaries

**User Story:** As the owner, I want one control room tab to act and the phone window to hold no credentials or PII, so that an ack happens once and a shared screen leaks nothing.

#### Acceptance Criteria

1. WHILE several Control_Room tabs are open, THE Control_Room SHALL let exactly one tab hold the Phone_Relay, using the lock `sirenus-phone-relay`.
2. WHEN the tab that holds the Phone_Relay closes, THE Control_Room SHALL let exactly one other open tab take the Phone_Relay within 5 seconds.
3. WHEN the Phone_Relay receives an audio request, THE Phone_Relay SHALL fetch the Call_Audio from the Audio_Url of the Drill_Config, and not from `config.json`, with the session of the Operator_User and send the result on the Phone_Channel.
4. IF the Audio_Handler request fails or returns no Call_Audio, THEN THE Phone_Relay SHALL send an audio failure message on the Phone_Channel and no Call_Audio.
5. WHEN the Phone_Relay receives an ack request, THE Phone_Relay SHALL send the Incident_Id with the `channel` `phone` to the route of the Ack_API for signed-in users, and no other `channel`.
6. IF the Ack_API rejects the ack or does not answer within 10 seconds, THEN THE Phone_Relay SHALL send the result `error` on the Phone_Channel and not retry the ack.
7. IF a Phone_Channel message does not have a known shape, THEN THE Phone_Window and THE Phone_Relay SHALL ignore it and send no reply.
8. THE Phone_Window SHALL open no Socket, make no request and read no sign-in session and no browser storage.
9. THE Phone_Channel SHALL carry no phone number, token, wait handle or incident summary.
10. THE Control_Room Ack button SHALL send no `channel` `phone`.

### Requirement 9: Operator audio and phone ack (from virtual-phone)

**User Story:** As the owner, I want the phone to hear the same words as the real call and its ack recorded as `phone`, so that the simulation is faithful and the timeline reads "acknowledged via Phone".

#### Acceptance Criteria

1. WHEN the Audio_Handler receives a request from a signed-in Operator_User for an open Incident with a current call, THE Audio_Handler SHALL return the Call_Audio built from the Script of the Script_Builder with the Voice_Config, with no phone number and no wait handle.
2. IF the Incident is unknown, THEN THE Audio_Handler SHALL answer a not-found error and return no audio.
3. IF the Incident is closed or has no current call, THEN THE Audio_Handler SHALL answer a conflict error and return no audio.
4. IF the request comes from a caller who is not signed in, THEN THE Audio_Handler SHALL answer an unauthorized error and return no audio.
5. WHEN the Audio_Handler receives a second request for the same Incident and Tier, THE Audio_Handler SHALL answer from its cache without a new speech synthesis.
6. THE Ack_API SHALL record the Ack_Channel of the route for signed-in users as `control-room-ui` 11.3, 11.12 and 11.13 state, and this spec adds no second rule.

### Requirement 10: Look and location

**User Story:** As a judge, I want a phone that looks like the wireframes and is a removable prop, so that the demo reads well and the core works without it.

#### Acceptance Criteria

1. WHEN the Phone_Window state changes, THE Phone_Window SHALL set its window title to "<state> — Sirenus phone", for example "Incoming call — Sirenus phone".
2. THE Phone_Window SHALL draw a handset.
3. WHEN the Phone_Window opens, THE Phone_Window SHALL show the keypad open.
4. THE Phone_Window SHALL show a coloured ring on keys 1 and 9 and on no other key.
5. THE Phone_Window page SHALL live in `web/virtual/phone/`, be built as an extra page of the Web_App build only if it exists, and be served at the Phone_Url.
6. THE Web_App SHALL import nothing from `web/virtual/`, and `web/virtual/` SHALL import nothing from the Web_App source in `web/src/`.
7. WHEN the Web_App is built with the page present, THE build SHALL set the Phone_Flag on, and otherwise off.
8. IF the Virtual_Phone is not Phone_Available, THEN THE Web_App SHALL hide "Open virtual phone", open no Phone_Window, start no Phone_Relay and keep every other Web_App behaviour unchanged, including the drill start.
9. WHEN `web/virtual/` is deleted, THE Web_App SHALL still build, pass its own tests and work, with no "Open virtual phone" button.
10. THE Web_App SHALL make no request to find the Phone_Window.

### Requirement 11: Call timing and hang up

**User Story:** As a judge, I want the key wait to start after the message and to hang up when I choose, so that I am never cut off while the message plays.

#### Acceptance Criteria

1. WHEN a replay finishes playing, THE Virtual_Phone SHALL restart the 8-second key wait of 4.8, except after the last replay, which hangs up (4.6).
2. WHILE the Call_Audio plays, THE Virtual_Phone SHALL run no key wait.
3. WHEN the Operator_User clicks Hang up, THE Virtual_Phone SHALL hang up, send no ack request and show Missed.
4. WHILE the Phone_Window shows "Audio could not play" (4.9), THE Virtual_Phone SHALL keep the keypad active so that key 1 still sends an ack request.
5. WHEN the Phone_Window shows "Audio could not play" (4.9), THE Virtual_Phone SHALL start the 8-second key wait of 4.8.

### Requirement 12: Joining a call in progress

**User Story:** As a judge who opens the phone mid-call, I want it to ring at once, so that I do not wait for the next tier.

#### Acceptance Criteria

1. WHEN the Phone_Relay replies to `hello` (7.2) and a Current_Call exists, THE Phone_Relay SHALL include the Current_Call in the reply, with the fields of a Call_Event.
2. WHEN the Phone_Relay replies to `hello` and no Current_Call exists, THE Phone_Relay SHALL include no call in the reply.
3. WHEN the Phone_Window is Waiting and receives a reply that includes a Current_Call, THE Virtual_Phone SHALL follow that Incident and enter Ringing at once.
4. WHEN the Phone_Window is not Waiting and receives a reply that includes a Current_Call, THE Virtual_Phone SHALL ignore the call and keep its state and followed Incident.
