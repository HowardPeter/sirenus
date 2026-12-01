# Requirements Document

## Introduction

Module M7 Control room, presentation layer (brief `docs/briefs/m7-control-room-ux.md`, revised 2026-11-27). It changes how the three screens of `control-room-ui` look, what they show and the UI language, in a light theme. It changes no backend, contract, `config.json` key, Data_Source method or level rule. Layout, order and UI text follow the owner's wireframes `docs/images/wireframes/<id>.png` and `<id>.md` (ids in the brief "Map"); where the brief and a wireframe disagree the brief wins. Visual rules are in `.kiro/steering/ui.md` and are not restated. `control-room-ui` and `control-room-ui-fix` are not edited; see "Changes to other specs". Out of scope: drill controls (M8, wireframe section 3), drill labels, Autopsy content (M9), the Virtual_Light drawing and Light_Window (spec `virtual-light`).

## Glossary

- **Sidebar**, **Rail**, **Tab_Bar**: The left navigation at 768 px and wider; its icon-only form at Level 3; the bottom navigation under 768 px.
- **Top_Bar**, **Status_Line**: The bar on every screen with the status text (one template per Timeline_Event type), "Updated {time}" and the link chip.
- **Countdown_Figure**: The countdown as a large `mm:ss` value with its meaning, and a static bar.
- **Empty_Incident_Screen**: The Incident screen when no incident is shown.
- **Data_Held**, **Open_List_Ok**: The open list has loaded successfully at least once; Data_Held and its latest read succeeded.
- **Fixture_Mode**, **Scenario**: The dev-only run of the Web_App with a fixture Data_Source and no session, and one named state of it.
- **Control_Room**, **Web_App**, **Data_Source**, **Socket**, **Open_Incident**, **Closed_Incident**, **Demo_User**, **Display_State**, **Light_Window**, **Tier_Wait**, **Timeline_Event**: As in `control-room-ui`.
- **Level**, **Tier**, **Ack**, **MTTA**, **MTTR**: As in `product.md`.

## Requirements

### Requirement 1: Navigation and shell

**User Story:** As a judge, I want navigation, the live state and sign-out always in reach, so that I can move around at any level.

#### Acceptance Criteria

1. THE Sidebar SHALL show the app name, the links Overview, Incident (with the count of Open_Incidents as a badge) and Incident review, a System block with both Tier_Wait values and the region, and "Open virtual light".
2. THE Sidebar SHALL end with a user row showing the display name (ID token claim `name`, then `email`, else "Signed in") and, for a Demo_User, "Shared demo", and opening a menu with "Signed in as {name}" and Sign out.
3. WHEN the Operator_User chooses Sign out, THE Web_App SHALL end the session through the session object and show the sign-in.
4. THE Top_Bar SHALL show a link chip: Live when connected, Connecting while connecting, Offline in neutral grey when disconnected.
5. IF the discovery of spec `virtual-light` finds no light, THEN THE Web_App SHALL hide the button "Open virtual light" (from virtual-light 10.4).
6. WHILE the discovery finds a light, THE Web_App SHALL show the button and open the Light_Window on press (`control-room-ui` 20.4).
7. IF the browser blocks the popup, THEN THE Web_App SHALL show the blocked-popup notice of `virtual-light`.

### Requirement 2: Top bar and status line

**User Story:** As an on-call engineer, I want one line that says what happened last, so that I read the state without opening anything.

#### Acceptance Criteria

1. THE Top_Bar SHALL appear on every screen with the Status_Line, "Updated {time}" (last successful read or push) and the link chip.
2. WHILE the Open_List_Ok holds, the Socket is connected and no Incident is open, THE Status_Line SHALL show "All quiet. No open incidents."
3. WHILE Data_Held holds, the Socket is connected and an Incident is open, THE Status_Line on the Overview, the Review screen and the Empty_Incident_Screen SHALL show the latest Timeline_Event of the Open_Incident ranked first by 8.2.
4. WHILE the Incident screen shows an Incident, THE Status_Line SHALL show the latest Timeline_Event of that Incident.
5. WHILE the open list has not loaded and no read has failed, THE Status_Line SHALL show "Loading…" and no quiet text.
6. IF the latest open-list read failed and Data_Held does not hold, THEN THE Status_Line SHALL show "Level unknown until incidents load."
7. IF the latest open-list read failed, Data_Held holds, the Socket is connected and no Incident is open, THEN THE Status_Line SHALL show "Level unknown until incidents load." and no quiet text.
8. WHILE Data_Held holds and the Socket is not connected, THE Status_Line SHALL show "Offline. Reconnecting…" in place of 2.2, 2.3 and 2.7.

### Requirement 3: Overview summary and lists

**User Story:** As a judge, I want the Overview to say whether anything is wrong, so that I understand it in five seconds.

#### Acceptance Criteria

1. WHILE the Open_List_Ok holds, the Socket is connected and no Incident is open, THE Overview SHALL show a card with the inline light, "Level 0 · Quiet" and "0 open incidents · system armed".
2. WHILE an Incident is open, or Data_Held holds and the Socket is not connected, THE Overview SHALL show stat tiles "Current level" ("Level {n} · {name}", "Offline" while the Socket is down), "Open" and "Not acknowledged".
3. WHILE the Open_List_Ok holds, the Socket is connected and no Incident is open, THE Overview SHALL show the empty sentences of the brief once each, in "Open incidents" and "Recently closed".
4. THE Overview SHALL show "Recently closed" as a table (Closed, Summary, Level, MTTA, MTTR, Channel) of the last five Closed_Incidents, refreshed when a `closed` Timeline_Event arrives.
5. WHILE the viewport is narrower than 768 px, THE Overview SHALL show each closed incident as one row card with When, Summary, "MTTA {t} · MTTR {t}" and "Channel: {channel}", and no Level column.
6. IF the latest open-list read failed and Data_Held does not hold, THEN THE Overview SHALL show "Could not load incidents." once, in an alert with Retry, and no tile with a Level.
7. IF the latest open-list read failed and Data_Held holds, THEN THE Overview SHALL show the same alert with Retry above the tiles and cards, and keep the held tiles and cards.

### Requirement 4: Incident cards

**User Story:** As an on-call engineer, I want each open incident as one card with its countdown, so that I know what to press next.

#### Acceptance Criteria

1. THE Overview SHALL show each Open_Incident as one card with Level badge, `summary` as sent, open time (absolute and relative), ack state and the Tier being called with its name and role.
2. WHILE an Open_Incident waits for an ack at Tier 1, THE card SHALL show the Countdown_Figure with "{t} until tier 2 is called".
3. WHILE an Open_Incident waits for an ack at Tier 2, THE card SHALL show the Countdown_Figure with "{t} until the wait ends".
4. IF the countdown reaches zero, THEN THE card SHALL show "Waiting for escalation" and no negative value (`control-room-ui` 13.5).
5. WHEN an Open_Incident is acked, THE card SHALL show "Acknowledged by {name} via {channel} at {time}", the muted line "No countdown once acknowledged." and no countdown.
6. THE Overview SHALL show the whole card as one link to the Incident screen and SHALL show no Ack button.

### Requirement 5: Levels and responsive layout

**User Story:** As a judge on a phone or at level 3, I want the layout to adapt without losing navigation, so that I always find the next step.

#### Acceptance Criteria

1. WHILE the Level is 3 and the viewport is 768 px or wider, THE Web_App SHALL collapse the Sidebar to the Rail with the labels Overview, Incident, Review, the Light button and an avatar that opens the user menu of 1.2, and hide the System block and the user name (amends `control-room-ui` 16.3).
2. WHILE the viewport is narrower than 768 px, THE Web_App SHALL show no Sidebar, a compact Top_Bar with the app name, chip and Status_Line, a Tab_Bar Overview, Incident, Review, the page title of the screen (Overview, Incident, Incident review) under the status row, and the user menu of 1.2, with the "Shared demo" badge and, when the discovery finds a light (from virtual-light), "Open virtual light", from an avatar in the Top_Bar.
3. WHILE the Level is 3, THE Top_Bar status area SHALL be solid red with white text, the page SHALL carry a red tint, and the Overview SHALL show the incident card at full width with "Open incident →" and without stat tiles and "Recently closed".
4. WHILE the Level is 1, THE Web_App SHALL use the Level 2 layout with an amber accent and an amber-tinted status area.
5. WHILE the viewport is 390 px wide, THE Incident screen SHALL show the Ack button above the fold (tests check DOM order only; the visual check checks the fold).

### Requirement 6: Incident screen

**User Story:** As an on-call engineer, I want the ack, the timeline and the context together, so that I decide on one screen.

#### Acceptance Criteria

1. THE Incident screen SHALL show the breadcrumb "Overview / Incident" and a header card with the inline light, `summary` as sent, Level badge, status badge, `source.kind`, opened time and open duration.
2. WHILE an Incident is open and not acked, THE header card SHALL show Acknowledge and the Countdown_Figure, with the rules of `control-room-ui` 11.1, 11.4 and 11.11.
3. WHILE an ack request runs, THE Acknowledge button SHALL read "Acknowledging…".
4. THE Incident screen SHALL show, as calm text directly under the button, "Someone already acknowledged this at {time}." (without a time: "Someone already acknowledged this.") for `control-room-ui` 11.5 and 11.9, "This incident is no longer waiting for an ack." for 11.10, and, once acked, "Acknowledged by {name} via {channel} at {time}" with the muted line "No countdown once acknowledged."
5. THE Incident screen SHALL show the Timeline newest first, with the latest row in the Status_Line colors.
6. THE Incident screen SHALL show error log lines in monospace with their log group, the first 20 and then "Show all ({n})".
7. THE Incident screen SHALL show CloudTrail events as a table (Time, Event, Service, Actor, Resource) with the note that CloudTrail can lag by several minutes.
8. THE Incident screen SHALL show a log line and a CloudTrail event of the same UTC instant at the same time, whatever the browser time zone.
9. THE Incident screen SHALL show the fetch time with a Refresh button, and `details` in a collapsed monospace block as received.
10. WHILE the Level is 3 or the viewport is narrower than 768 px, THE Incident screen SHALL show one column: header card with Acknowledge, Timeline, then context.

### Requirement 7: Incident context states

**User Story:** As an on-call engineer, I want a failing context section to say so without hiding the other, so that I use what loaded.

#### Acceptance Criteria

1. THE Incident screen SHALL show a badge "Partial", "Throttled" or "Error" in the title of a context section with that status, and render the other section.
2. IF a context section failed, THEN THE Incident screen SHALL show "Couldn't load." in that section.
3. WHEN the reply has no logs section, THE Incident screen SHALL omit the log panel and let CloudTrail take the column.
4. WHEN `skipped` is `other_account`, THE Incident screen SHALL show "Context is from another account — not shown." in place of both sections.

### Requirement 8: Incident tab and empty screen

**User Story:** As a judge, I want the Incident link to always lead somewhere true, so that I never see "quiet" when the system is not.

#### Acceptance Criteria

1. WHEN the path is `/incidents` and Open_Incidents exist, THE Web_App SHALL show the first-ranked Open_Incident and replace the URL with `/incidents/:id`.
2. THE Web_App SHALL rank by Level, highest first, an Open_Incident without a Level below every Open_Incident with one, ties by newest `occurredAt`.
3. WHILE the path is `/incidents` and the Empty_Incident_Screen is shown, WHEN an Open_Incident appears by push or refetch, THE Web_App SHALL replace the URL as in 8.1.
4. WHEN the path is `/incidents`, the Open_List_Ok holds, the Socket is connected and no Incident is open, THE header card SHALL read "No open incident" with the sentence and the "Go to Incident review" button of the brief.
5. WHILE the open list has not loaded and no read has failed, THE header card SHALL show a Skeleton in place of the sentence of 8.4.
6. IF the latest open-list read failed and no Incident is open, THEN THE header card SHALL show the error alert with Retry in place of the sentence of 8.4.
7. WHILE Data_Held holds, the Socket is not connected and no Incident is open, THE header card SHALL show "Offline. Reconnecting…" in place of the sentences of 8.4 and 8.6.
8. WHEN the path is `/incidents/:id` and the id names no known Incident, THE header card SHALL read "Incident not found." and show no load error.

### Requirement 9: Empty Incident screen

**User Story:** As a judge, I want the empty screen to show where things will appear, so that the layout is the same with and without an incident.

#### Acceptance Criteria

1. THE Empty_Incident_Screen SHALL show the Timeline with "No events yet." and the context area with "Error logs and recent CloudTrail changes appear here for an open incident." in every state of 8.4 to 8.8.
2. THE Empty_Incident_Screen SHALL show no Ack button and no countdown, and make no context request.
3. THE Empty_Incident_Screen SHALL show the inline light with the current Display_State (rules in `control-room-ui` 17.1 to 17.3), drawn as the static inline dot of `virtual-light` 2.7 with no blink, rotation or sound (from virtual-light).

### Requirement 10: Incident review screen

**User Story:** As an on-call engineer, I want past incidents with their numbers, so that I see how we responded.

#### Acceptance Criteria

1. THE Review screen SHALL show tiles "Average MTTA", "Average MTTR" and "Closed incidents", with "—" for a missing average.
2. THE Review screen SHALL show a table with columns When, Summary, MTTA, MTTR, Escalations, Channel, Tier and Drill, with a sticky header and right-aligned numbers.
3. WHILE the viewport is narrower than 768 px, THE Review screen SHALL show each closed incident as one row card with When, Summary, "MTTA {t} · MTTR {t}" and "Channel: {channel}", and no Escalations, Tier or Drill.
4. WHERE an Incident has no ack, THE Review screen SHALL show "no ack" in place of MTTA and "—" for channel and tier.
5. THE Review screen SHALL leave the Drill column and the Autopsy slot empty (`control-room-ui` 15.4) and open the Incident screen on row select.
6. WHILE no Closed_Incident exists, THE Review screen SHALL show "No closed incidents yet."

### Requirement 11: States, formats and text

**User Story:** As a judge, I want no blank gaps, one way to read times and English text, so that the screen feels finished.

#### Acceptance Criteria

1. THE Web_App SHALL show the four region states of `ui.md` "States" and the formats of `ui.md` "Time and numbers", from one formatter, and keep data already shown when a read fails.
2. THE Web_App SHALL show every label, notice, dialog, status template and light label in English from `ui-text.ts`, with no Vietnamese label left (amends `control-room-ui` 16.5).
3. WHEN a Demo_User signs in, THE Web_App SHALL show once per session the dialog "Shared demo" with the text of the brief and the button "Got it" (`control-room-ui` 12.1).

### Requirement 12: Fixture mode

**User Story:** As the owner, I want to see every state without AWS, so that I can check the screens against the wireframes.

#### Acceptance Criteria

1. WHEN the Operator_User runs the fixture script, THE Web_App SHALL start in Fixture_Mode on port 5174 with no session and no route guard.
2. WHEN a Scenario name is in the query, THE Web_App SHALL render that Scenario of the brief "Map" or `refresh-error`, and an unknown name SHALL fall back to `quiet`.
3. THE Fixture_Mode SHALL provide a `refresh-error` Scenario that loads the `level2-waiting` data and then fails the next open-list read (3.7).
4. THE Fixture_Mode SHALL provide a `live` Scenario that plays a scripted timeline on fixed delays with no random part.
5. THE production build SHALL contain no fixture code.

## Changes to other specs

Amended by reference: `control-room-ui` 11.5, 11.9, 11.10, 12.1, 12.2, 13.1, 13.3, 13.4, 13.6, 14.x, 16.1 to 16.5, 20.4; `control-room-ui-fix` 2.2, 2.14. Items of this file amended "(from virtual-light)": 1.5, 5.2 and 9.3. `control-room-ui` 17.1 to 17.3 stay as the Display_State rules; 2.2 to 2.8 and 8.4 to 8.7 add that the quiet text needs the same condition as a green Display_State. Data-layer follow-ups in `web/src/data/` (no new Data_Source method): the review mapper keeps the per-incident `level` as an optional `level` on `ReviewItem`; `ContextReply` log lines gain `group`; the mapper turns Logs Insights timestamps into ISO UTC.
