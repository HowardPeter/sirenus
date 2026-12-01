# Requirements Document

## Introduction

Module M8 Nightmare Drill, web side (brief `docs/briefs/m8-drill-web.md`, fixes in `docs/briefs/m8-drill-fix.md` part 3 after the owner's first live drill). It adds the controls a judge needs to run a drill from the Control_Room: start a drill, see that one is running and what to do next, end the fault, and see how a drill ended. The incident a drill causes is a real incident and shows on the existing screens. Layout follows the owner's wireframes `docs/images/wireframes/3a`–`3p` and the sketches of the fix brief (indigo drill accent); where the brief and a wireframe disagree on a rule, the brief wins. Visual rules are in `.kiro/steering/ui.md` and are not restated. The wire shapes come from `drill-engine` 2, 5, 7, 8 and 9. A Run reply holds only the scenario id, so title and postmortem come from the Drill_Scenarios. This spec changes `web/` only and edits no other spec; see "Changes to other specs".

## Glossary

- **Drill_Config**: The optional file `/drill.json` with `drillApiUrl` and `callMode`.
- **Drill_On**: The state in which Drill_Config is valid. **Drill_Off**: Any other state.
- **Drill_API**, **Run**, **Phase**, **End_Reason**, **Page_Alarm**: As in `drill-engine`.
- **Drill_Scenario**: A Scenario of `drill-engine`: one scripted drill with a title, a postmortem and a story. Not a fixture Scenario.
- **Call_Mode**: `callMode` of Drill_Config: `real`, `stub` or unknown (missing or any other value).
- **Drill_Control**: The Top_Bar control that shows Start drill, the running drill or the Result_Chip.
- **Start_Dialog**, **Running_Popover**: The modal that starts a drill; the popover that shows the active Run.
- **Result_Chip**, **Result_Popover**: The Drill_Control state, and its popover, that show how the latest `done` Run ended.
- **Active_Run**: A Run in Phase `warming`, `injecting` or `recovering`.
- **Last_Run**: The newest Run that is `done`.
- **Drill_Incident**: The newest open incident whose `occurredAt` is not earlier than the `warming` start time of the Active_Run. An older incident is never the Drill_Incident.
- **Step_List**: The three steps (alarm, acknowledge, fix) the Running_Popover shows in Phase `injecting`.
- **Control_Room**, **Web_App**, **Data_Source**, **Socket**, **Demo_User**, **Operator_User**: As in `control-room-ui`.
- **Top_Bar**, **Fixture_Mode**, **Scenario** (a fixture state): As in `control-room-ux`.

## Requirements

### Requirement 1: Drill discovery

**User Story:** As a judge, I want the drill controls only where a drill exists, so that a plain deployment shows nothing drill-related.

#### Acceptance Criteria

1. WHEN the Web_App has loaded `config.json`, THE Web_App SHALL request Drill_Config once per page load, with no retry.
2. WHEN the Drill_Config reply is JSON with an https `drillApiUrl`, THE Web_App SHALL set Drill_On.
3. IF the Drill_Config request fails, the file is missing, the reply is not JSON, or `drillApiUrl` is missing or not https, THEN THE Web_App SHALL set Drill_Off and show no error.
4. WHILE the Drill_Config request is pending, THE Web_App SHALL behave as Drill_Off.
5. WHILE Drill_Off holds, THE Web_App SHALL show no drill control, text or notice on any screen.
6. WHILE Drill_Off holds, THE Web_App SHALL make no request to the Drill_API.
7. IF Call_Mode is unknown, THEN THE Web_App SHALL set Drill_On and use the unknown-mode call notice of 4.5.
8. THE Web_App SHALL reach the drill only through Drill_Config and the Drill_API.

### Requirement 2: Drill status and refresh

**User Story:** As a judge, I want the drill state to stay current, so that I know when it moves on.

#### Acceptance Criteria

1. WHEN Drill_On is set, THE Web_App SHALL read the latest Run, the Active_Run first.
2. WHILE an Active_Run exists and the tab is visible, THE Web_App SHALL read the latest Run every 5 seconds.
3. WHILE no Active_Run exists and the tab is visible, THE Web_App SHALL read the latest Run every 30 seconds.
4. WHILE the browser tab is hidden, THE Web_App SHALL make no drill status read.
5. WHEN the tab becomes visible, THE Web_App SHALL read the latest Run at once.
6. WHEN a drill start or End fault request succeeds, THE Web_App SHALL read the latest Run at once.
7. WHEN the Socket pushes an `opened` or `closed` Timeline_Event, THE Web_App SHALL read the latest Run at once.
8. THE Web_App SHALL open no second Socket for the drill.

### Requirement 3: Drill control in the Top_Bar

**User Story:** As a judge, I want to see on every screen whether a drill is running, so that a quiet screen does not look broken.

#### Acceptance Criteria

1. WHILE Drill_On holds, THE Top_Bar SHALL show the Drill_Control right after the link chip on every screen and at every Level.
2. WHILE no Active_Run exists and no Result_Chip applies (15.1), or the first status read has not finished, THE Drill_Control SHALL show a Start drill button that opens the Start_Dialog.
3. WHILE an Active_Run exists and its Drill_Scenario is known, THE Drill_Control SHALL show "Drill · {title} · {label}" with a static dot, and opening it shows the Running_Popover.
4. WHILE an Active_Run exists and the Drill_Scenarios are not loaded or lack its scenario id, THE Drill_Control SHALL show "Drill · {label}" with a static dot.
5. THE Drill_Control and Running_Popover SHALL name the Phases "Starting" (`warming`), "Fault on" (`injecting`) and "Recovering" (`recovering`), and the chip label in `injecting` SHALL follow 16.6.
6. WHILE the viewport is narrower than 768 px, THE Drill_Control SHALL show "Start drill" or "Drill · {label}" without title and time, and THE Start_Dialog, Running_Popover and Result_Popover SHALL use the full width.
7. WHILE an Active_Run exists, THE Web_App SHALL offer no way to open the Start_Dialog.
8. THE Drill_Control SHALL show no motion.
9. WHILE the label is "Starting", "Waiting for alarm" or "Recovering", THE Drill_Control SHALL show the time in phase after the label and keep it current.

### Requirement 4: Start dialog content

**User Story:** As a judge, I want to know what a drill will do before I start it, so that I am not surprised by a ringing phone.

#### Acceptance Criteria

1. WHEN a status read first returns any Run, or the Start_Dialog first opens, whichever comes first, THE Web_App SHALL load the Drill_Scenarios once and keep them.
2. THE Start_Dialog SHALL list the Drill_Scenarios in `order` as a radio group, with the first preselected, showing title, postmortem company, date and the one line on what breaks.
3. THE Start_Dialog SHALL show the story, the postmortem link and the maximum duration of the selected Drill_Scenario.
4. THE Start_Dialog SHALL show an intro text that a drill breaks the demo checkout for real and Sirenus then handles it like any incident.
5. THE Start_Dialog SHALL show the call notice of the Call_Mode: `real` "This calls the real on-call phone.", `stub` "Calls are simulated: the timeline records them and no phone rings. Acknowledge on the Incident screen.", unknown "This may call the on-call phone."
6. WHILE a Demo_User is signed in, THE Start_Dialog SHALL show that everyone signed in to the shared demo sees the drill and can end it, and an Operator_User outside the group `demo` SHALL see no such line.
7. WHERE a Last_Run exists, THE Start_Dialog SHALL show its End_Reason ("Fault ended", "Max time", "Safety stop" or "Failed"), its start time and, when its Drill_Scenario is known, its title.

### Requirement 5: Start a drill

**User Story:** As a judge, I want to start a drill and get a clear answer, so that I know it began or why not.

#### Acceptance Criteria

1. WHEN the Operator_User chooses Start drill, THE Web_App SHALL send one start request for the selected Drill_Scenario.
2. WHILE the start request is in flight, THE Start_Dialog SHALL show the button as "Starting…" and disabled, and keep all other content.
3. WHEN the Drill_API accepts the start, THE Web_App SHALL close the Start_Dialog.
4. IF the Drill_API refuses with `busy`, THEN THE Start_Dialog SHALL stay open and show "Another drill is running." in an alert.
5. IF the Drill_API refuses with `alarm_active`, THEN THE Start_Dialog SHALL stay open and show "The page alarm is already firing. Wait until it is OK." in an alert.
6. IF the Drill_API refuses with `daily_limit`, THEN THE Start_Dialog SHALL stay open and show "The daily drill limit is reached. Try again tomorrow." in an alert.
7. IF the start fails with `unknown_scenario`, a server error or a network error, THEN THE Start_Dialog SHALL stay open and show "The drill could not start. Try again." in an alert.
8. WHEN a start attempt fails, THE Start_Dialog SHALL enable the button, and a new attempt SHALL replace the previous alert.
9. WHEN the Operator_User chooses Start drill in the Top_Bar or submits the Start_Dialog, THE Web_App SHALL open the virtual windows as specs `virtual-light` and `virtual-phone` define, and the start request of 5.1 to 5.8 SHALL not change (from virtual-light).

### Requirement 6: Running popover

**User Story:** As a judge, I want to see where the drill is, so that I know what to expect next.

#### Acceptance Criteria

1. WHILE the Drill_Scenario of the Active_Run is known, THE Running_Popover SHALL show its title as a link to its postmortem.
2. THE Running_Popover SHALL list the three Phases in drill order, each with its start time, Phases before the current one marked "✓", the current one marked "●" and later ones "–".
3. THE Running_Popover SHALL show "Ends by {time} at the latest", the latest time the fault can end.
4. WHILE the Phase is `warming`, THE Running_Popover SHALL show "Starting traffic and the fault. This takes a few seconds."
5. WHILE the Phase is `injecting`, THE Running_Popover SHALL show the Step_List of requirement 16.
6. WHILE the Phase is `recovering`, THE Running_Popover SHALL show "Fault removed. Waiting for the alarm to return to OK; the incident then closes."
7. THE Running_Popover SHALL show no progress animation.
8. THE Running_Popover SHALL show no link to an incident.

### Requirement 7: End fault

**User Story:** As a judge, I want to say "I fixed it", so that the alarm returns to OK and the incident closes.

#### Acceptance Criteria

1. WHILE the Phase is `warming` or `injecting` and `endRequested` is empty, THE Running_Popover SHALL show the End fault button.
2. WHILE the Phase is `warming` or `injecting` and `endRequested` is empty, THE Running_Popover SHALL show a line that End fault stands for the user's fix and the incident closes in a few minutes.
3. WHILE the Phase is `recovering`, THE Running_Popover SHALL show no End fault button.
4. WHEN the Operator_User chooses End fault, THE Web_App SHALL send one request to end the Active_Run.
5. WHILE the end request is in flight, THE Running_Popover SHALL show the button as "Ending…" and disabled.
6. IF the end request fails, THEN THE Running_Popover SHALL show "Could not end the fault. Try again." in an alert and enable the button.
7. THE Web_App SHALL show End fault in the Running_Popover only, and not on the Incident screen (`control-room-ui` 14.8).
8. WHILE the Phase is `warming` or `injecting` and `endRequested` is set, THE Running_Popover SHALL show no End fault button and the static line "Ending the fault…" (the Run leaves the Phase within about 30 seconds, `drill-engine` 5.2).

### Requirement 8: Drill and real incidents

**User Story:** As an on-call engineer, I want a drill to show up like any incident, so that the drill tests the real screens.

#### Acceptance Criteria

1. THE Web_App SHALL offer no drill screen or route.
2. WHILE an Active_Run exists and the core has opened no incident, THE Overview, Incident screen and Review screen SHALL behave as for a quiet system.
3. WHILE an Active_Run exists, only the Drill_Control, its popovers and the notification of requirement 14 SHALL change because of the Run.
4. WHEN the core opens an incident for a drill, THE Web_App SHALL show it on the Overview, Incident screen and Review screen as it shows any incident.
5. THE Web_App SHALL show no drill-related text on an incident, a status line, the Review screen or the content of any screen.
6. THE Review screen SHALL show the MTTA, MTTR and escalations of a drill's incident as it shows them for any incident.

### Requirement 9: Wire shapes and errors

**User Story:** As the owner, I want a wrong reply to fail safely, so that a changed backend never blanks the screen.

#### Acceptance Criteria

1. WHEN the Drill_API replies with a Run, a Run list or a Drill_Scenario list, THE Web_App SHALL accept it only if the reply has the shape of `drill-engine` 7.3 and 8.1.
2. IF a Drill_API reply has the wrong shape, THEN THE Web_App SHALL treat it as a `server` error and not throw.
3. IF a Drill_API request fails at the network level, THEN THE Web_App SHALL treat it as a `server` error.
4. THE Web_App SHALL send every Drill_API request with the signed-in user's access token.
5. THE Web_App SHALL make its drill network requests only in the live Data_Source code.
6. THE Web_App SHALL map an error reply by its `code` and never by its message text.
7. IF an error reply carries an unknown `code`, THEN THE Web_App SHALL treat it as a `server` error.
8. IF the Drill_API replies 401, THEN THE Web_App SHALL follow the token renewal and sign-in notice of `control-room-ui` 1.3 and 1.7, and not show a `server` error.

### Requirement 10: Loading and error states

**User Story:** As a judge, I want the drill controls to say what is happening when data is slow or missing, so that I am not left guessing.

#### Acceptance Criteria

1. WHILE the Drill_Scenarios are loading, THE Start_Dialog SHALL show placeholder rows and Start drill disabled.
2. IF the Drill_Scenario list is empty, THEN THE Start_Dialog SHALL show "No scenarios available." and Start drill disabled.
3. IF the Drill_Scenarios cannot load, THEN THE Start_Dialog SHALL show "Scenarios could not load." with Retry and Start drill disabled.
4. WHEN Retry is chosen in the Start_Dialog, THE Start_Dialog SHALL show the loading state until the load ends.
5. IF a status read fails, THEN THE Drill_Control SHALL keep its last state.
6. IF a status read fails, THEN THE Running_Popover SHALL show "Drill status not updated since {time}." with Retry.
7. WHEN Retry is chosen in the Running_Popover, THE Web_App SHALL read the latest Run once.
8. IF a status read fails, THEN THE Web_App SHALL still allow Start drill, because the Drill_API refuses a second Run with `busy`.

### Requirement 11: Fixture mode

**User Story:** As the owner, I want every drill state in Fixture_Mode, so that I can check each one without AWS.

#### Acceptance Criteria

1. WHEN a Scenario name is `drill-off`, `drill-idle`, `drill-dialog-real`, `drill-dialog-stub`, `drill-dialog-unknown-call`, `drill-dialog-demo-user`, `drill-dialog-loading`, `drill-dialog-error`, `drill-start-busy`, `drill-start-alarm-active`, `drill-daily-limit`, `drill-warming`, `drill-injecting`, `drill-recovering`, `drill-end-error` or `drill-status-stale`, THE Fixture_Mode SHALL render that drill state.
2. WHEN the Scenario name is `drill-ending`, THE Fixture_Mode SHALL render the Running_Popover in Phase `injecting` with `endRequested` set.
3. THE `live` Scenario SHALL gain a drill variant that plays Start, starting, fault on, the incident opening on the Overview, ack, End fault, recovering, closed, then the Result_Chip "Fault ended", on fixed delays only.
4. THE Fixture_Mode drill data SHALL have the shape of the mapped `drill-engine` golden replies.
5. THE production build SHALL contain no fixture code (`control-room-ux` 12.5).
6. WHEN the Scenario name is `starting`, THE Fixture_Mode SHALL render a Run in Phase `warming` that is 2 seconds old.
7. WHEN the Scenario name is `fault-waiting`, THE Fixture_Mode SHALL render a Run in Phase `injecting` with no Drill_Incident (step 1 current).
8. WHEN the Scenario name is `fault-unacked`, THE Fixture_Mode SHALL render a Run in Phase `injecting` with an open, unacknowledged Drill_Incident (step 2 current).
9. WHEN the Scenario name is `fault-acked`, THE Fixture_Mode SHALL render a Run in Phase `injecting` with a Drill_Incident acknowledged by phone, step 3 current, the filled chip and the Running_Popover open on load.
10. WHEN the Scenario name is `ended-failed-denied`, THE Fixture_Mode SHALL render a `done` Run with End_Reason `failed` and `failure` `fault_start_denied`, 1 minute old, the Result_Popover open on load and an unrelated open incident.
11. WHILE the Scenario is `ended-failed-denied`, THE incident card and the Incident screen SHALL contain no drill-related text.
12. WHEN the Scenario name is `ended-ok`, THE Fixture_Mode SHALL render a `done` Run with End_Reason `ended`, 3 minutes old, and the Result_Chip only.
13. WHEN the Scenario name is `ended-old`, THE Fixture_Mode SHALL render a `done` Run with End_Reason `failed`, 11 minutes old, and Start drill.
14. WHEN the Scenario name is `incident-long-context`, THE Fixture_Mode SHALL render an incident with 57 error log lines, 25 recent-change rows and a long `details.reason`.

### Requirement 12: Verification against wireframes and the backend

**User Story:** As the owner, I want drill screens and wire shapes checked, so that a change on either side fails a check.

#### Acceptance Criteria

1. THE Web_App SHALL have a screenshot of every drill fixture Scenario and of every Scenario of 11.6 to 11.14 at 1440×900 and at 390×844 in `web/screenshots/`.
2. THE screenshots SHALL be compared with the wireframes `3a`–`3p` and the sketches of `docs/briefs/m8-drill-fix.md` as in `ui.md` "Visual check".
3. THE web tests SHALL feed every golden file of `demo-harness/tests/golden/` through the live Data_Source with a fake fetch.
4. WHERE `demo-harness/tests/golden/` is absent, THE golden tests SHALL be skipped and not fail.
5. WHERE `demo-harness/` is absent, THE Web_App SHALL still build and pass its other tests.
6. WHILE the Scenario is `incident-long-context` at 1440×900, THE whole Incident screen SHALL fit in 2 viewport heights or less.

### Requirement 13: Popover details and run changes

**User Story:** As a judge, I want the controls to stay correct when data is missing or the drill moves on, so that I never see a wrong state.

#### Acceptance Criteria

1. WHEN a Phase before the current one has no start time, THE Running_Popover SHALL show that Phase as "Skipped".
2. WHILE the Drill_Scenario of the Active_Run is not known, THE Running_Popover SHALL show its header without a title and without a link.
3. WHEN the Active_Run reaches `done` while the Running_Popover is open, THE Web_App SHALL close the Running_Popover and open the Result_Popover only as 15.6 states.
4. WHEN the Active_Run reaches `done`, THE Drill_Control SHALL show the Result_Chip (15.1).
5. WHEN a status read finds an Active_Run while the Start_Dialog is open, THE Start_Dialog SHALL stay open, and a start then fails with `busy` (5.4).
6. IF the Drill_Scenarios cannot load, THEN THE Web_App SHALL still show the Drill_Control and allow opening the Start_Dialog.

### Requirement 14: Starting and fault-on notice

**User Story:** As a judge, I want to know the click worked and why nothing happens for about two minutes, so that I do not think the drill is stuck.

#### Acceptance Criteria

1. WHEN a status read in this tab sees a Run first reach Phase `injecting`, THE Web_App SHALL show one notification, once per run id.
2. THE notification SHALL have the title "Fault is on" and the body "The demo shop is now failing on purpose. Waiting for CloudWatch to raise the alarm, usually about 2 minutes. The incident appears here when it does."
3. WHEN a page loads while the Run is already in Phase `injecting`, THE Web_App SHALL show no notification.
4. WHEN the Socket pushes `opened` or the Run leaves Phase `injecting`, THE Web_App SHALL close the notification.
5. THE notification SHALL have a close button.
6. THE Web_App SHALL close the notification by no timer.
7. THE notification SHALL use the indigo drill accent, sit top-right under the Top_Bar and show no animation.
8. WHILE the viewport is narrower than 768 px, THE notification SHALL span the full width under the Top_Bar.

### Requirement 15: Result chip and result popover

**User Story:** As a judge, I want to see that a drill has ended and how, so that a stopped drill is never invisible.

#### Acceptance Criteria

1. WHILE the latest Run is `done`, its `done` start time is less than 10 minutes old on the browser clock and the user has not dismissed it, THE Drill_Control SHALL show the Result_Chip instead of Start drill.
2. WHEN 10 minutes have passed or the user closes the Result_Popover with its ✕, THE Drill_Control SHALL show Start drill again, and the dismissal SHALL last for the tab session, keyed by run id.
3. THE Result_Popover SHALL show the title as a link to its postmortem while the Drill_Scenario is known, and a ✕ that dismisses it.
4. THE Result_Popover SHALL list the Phases with "✓" and start time, "Skipped" for a Phase with no start time, and a last row "Ended · {End_Reason label}" with the `done` time.
5. WHEN the Operator_User chooses Start drill in the Result_Popover, THE Web_App SHALL open the Start_Dialog and close the Result_Popover.
6. WHEN a status read first sees a Run move from active to `done` with End_Reason `failed`, THE Web_App SHALL open the Result_Popover once per run id, if the tab is visible and no Start_Dialog is open.
7. WHEN a Run ends with any other End_Reason, THE Web_App SHALL not open the Result_Popover by itself.

### Requirement 16: Step list and next-action chip

**User Story:** As a judge, I want to be told what to do after the alarm and the ack, so that I know the next step.

#### Acceptance Criteria

1. WHILE the Phase is `injecting` and `endRequested` is empty, THE Running_Popover SHALL show the Step_List with the current step "●" in bold, done steps "✓" with a time, and later steps dimmed.
2. THE Step_List step 1 SHALL read "Waiting for the alarm (about 2 minutes)" until a Drill_Incident exists, then "Alarm fired, incident opened" with its open time.
3. THE Step_List step 2 SHALL read "Acknowledge it on the phone or the Incident screen" until the Drill_Incident has an ack event, then "Acknowledged ({channel})" with the ack time.
4. THE Step_List step 3 SHALL read "Fix it: press End fault" and never show "✓" while the Phase is `injecting`.
5. WHEN the Operator_User ends the fault before step 2 is done, THE Web_App SHALL accept it and show no Step_List afterwards.
6. WHILE the Phase is `injecting` and `endRequested` is empty, THE Drill_Control label SHALL be "Waiting for alarm" at step 1, "Acknowledge" at step 2 and "Next: End fault" at step 3.
7. WHILE the Phase is `injecting`, `endRequested` is empty and step 3 is current, THE Drill_Control SHALL use the filled indigo variant, with no motion.
8. WHEN step 2 changes from not done to done on any change of the Run or of the live incident store, including an ack pushed by the Socket `acked`, THE Web_App SHALL open the Running_Popover once per run id, if the tab is visible and no dialog is open.
9. WHEN both the first drill read and the first load of the incident store have finished, THE Web_App SHALL take the step state as baseline and SHALL not open the Running_Popover for an ack already present at that baseline (as 14.3 for the notice).
10. WHILE the Phase is `injecting` and `endRequested` is set, THE Drill_Control label SHALL be "Ending fault" with no time, in the default (light) variant, and "Drill · Ending fault" below 768 px.

### Requirement 17: Incident screen layout

**User Story:** As an on-call engineer, I want the alarm name in view and the long lists contained, so that I find what I need without scrolling the page.

#### Acceptance Criteria

1. THE Incident screen SHALL show the Details (raw) card directly after the incident header card and before the Timeline and Context, at every width.
2. THE Details (raw) card SHALL be open by default and show no card when `details` is absent.
3. THE Details (raw) code block SHALL wrap long values, scroll vertically beyond 12rem and show no sideways scroll.
4. THE Error logs block SHALL scroll inside a box of at most 24rem, and "Show all" SHALL load every line into the same box without growing it.
5. THE recent-changes (CloudTrail) table SHALL scroll inside a box of at most 20rem with a sticky header row, and the phone list SHALL have the same maximum height.
6. THE scroll boxes SHALL be keyboard-focusable and carry the section title as accessible name.
7. THE layout of this requirement SHALL be the same for every incident and show nothing drill-related.

### Requirement 18: Failure field of the Run

**User Story:** As the owner, I want the web to read why a drill failed without breaking on new values, so that a backend change never blanks the drill controls.

#### Acceptance Criteria

1. THE Web_App SHALL accept an optional `failure` on a Run with the values `fault_start_denied`, `fault_start_failed` and `worker_error`.
2. IF `failure` is an unknown string or of the wrong type, THEN THE Web_App SHALL map it to absent and not treat the Run reply as a `server` error.
3. WHEN `failure` is absent, THE Web_App SHALL accept the Run.
4. WHEN a golden file with a `done` Run with `failure` exists in `demo-harness/tests/golden/`, THE golden checks of 12.3 SHALL decode its `failure` value.

### Requirement 19: Result chip label and popover texts

**User Story:** As a judge, I want a plain statement of how the drill ended, so that I know whether the fault ever ran.

#### Acceptance Criteria

1. THE Result_Chip SHALL read "Drill · {title} · {End_Reason label}" with the labels of 4.7, without the title when it is unknown, and "Drill · {End_Reason label}" below 768 px.
2. WHERE the End_Reason is `failed`, THE Result_Chip SHALL show "Failed" in red text, and other labels in default text.
3. WHERE the End_Reason is `ended`, THE Result_Popover SHALL show "Drill finished. Open Incident review to see MTTA and MTTR." with a link to the Review screen.
4. WHERE the End_Reason is `max_duration`, THE Result_Popover SHALL show "The fault ran its maximum time and was removed." in a gray alert.
5. WHERE the End_Reason is `safety_alarm`, THE Result_Popover SHALL show "The safety alarm stopped the drill early." in a gray alert.
6. WHERE the End_Reason is `failed` and `failure` is `fault_start_denied`, THE Result_Popover SHALL show "The drill stopped before the fault started: the fault service is not set up in this account. Nothing was broken by it. An incident open now has another cause." in a red alert.
7. WHERE the End_Reason is `failed` and `failure` is any other value or absent, THE Result_Popover SHALL show "The drill stopped because of an error. The fault was removed. An incident open now has another cause." in a red alert.

## Changes to other specs

Referenced, never edited: `control-room-ux` 2 (Top_Bar) gains one control after the link chip, only when Drill_On holds. `control-room-ui` 2 (config) is unchanged because Drill_Config is a separate optional file. `control-room-ui` 11.10 (network only in `web/src/data/live/`) also covers the drill requests. `control-room-ui` 14.8 is unchanged. Requirement 17 changes the Incident screen of `control-room-ui` for every incident.
