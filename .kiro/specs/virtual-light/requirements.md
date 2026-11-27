# Requirements Document

## Introduction

Module M7, virtual light. The Virtual_Light is the beacon on screen: the same six display states, colours and blink patterns as the beacon in `.kiro/specs/beacon-firmware/design.md` ("Patterns"). It opens in its own small window so a judge can put it next to the Control_Room, the way the real beacon sits on a desk. Input is `docs/briefs/m7-virtual-light.md`. This spec owns drawing the light, the Light_Window, the Light_Channel and the opening of the window. `control-room-ui` keeps computing the display state, sending it on the Light_Channel, and the small inline light in Overview (13.2) and Incident (14.2). The "Open virtual light" button and the blocked-popup notice are `control-room-ui` screens; their behaviour is defined here. Requirement 17 of `control-room-ui` moves here; the moved items are marked "(moved from control-room-ui 17.x)".

No backend, route or Terraform, and no new field in the incident event (`contracts/incident-event/v0`) or in a Timeline_Event. Out of scope: the virtual phone and judge mode (P5), MQTT in the browser, sound, vibration, notifications, a mobile layout, more than one Light_Window, a light per incident in the Light_Window.

## Glossary

- **Virtual_Light**: The web component that draws one Display_State.
- **Display_State**: One of level 0, level 1, level 2, level 3, no-data, offline.
- **Light_Window**: The small browser window at `/light` that shows the Virtual_Light.
- **Light_Channel**: The same-browser, same-origin message path from Control_Room tabs to the Light_Window.
- **State_Message**: A Light_Channel message that carries a Display_State and a send time (`sentAt`).
- **Hello_Message**: A Light_Channel message that the Light_Window sends on load to ask for the current state.
- **Control_Room**, **Web_App**, **Socket**: As in `control-room-ui`.

## Requirements

### Requirement 1: Display states and patterns

**User Story:** As a judge without a beacon, I want a light that matches the real one, so that I see the same state.

#### Acceptance Criteria

1. THE Virtual_Light SHALL draw exactly one Display_State at a time, taken from its input (moved from control-room-ui 17.1).
2. WHILE the Display_State is level 0, THE Virtual_Light SHALL show steady green (moved from control-room-ui 17.2).
3. WHILE the Display_State is level 1, THE Virtual_Light SHALL show a yellow breathe with a 4 second period (moved from control-room-ui 17.3).
4. WHILE the Display_State is level 2, THE Virtual_Light SHALL blink red, 500 ms on and 500 ms off (moved from control-room-ui 17.4).
5. WHILE the Display_State is level 3, THE Virtual_Light SHALL blink red with a 334 ms period, and never more than 3 flashes in any one-second window (moved from control-room-ui 17.5).
6. WHILE the Display_State is no-data, THE Virtual_Light SHALL show dim white with a 100 ms blink every 3 seconds, and not green (moved from control-room-ui 17.6).
7. WHILE the Display_State is offline, THE Virtual_Light SHALL show blue, 2 seconds on and 2 seconds off, and not green (moved from control-room-ui 17.7).
8. WHEN the Display_State changes, THE Virtual_Light SHALL restart the pattern of the new Display_State from its start.

### Requirement 2: Light component rules

**User Story:** As the owner, I want the light to be a plain drawing, so that it shows only the state it is given and is the same everywhere.

#### Acceptance Criteria

1. THE Virtual_Light SHALL differ in colour or pattern for every pair of Display_States.
2. THE Virtual_Light SHALL contain no random timing (moved from control-room-ui 17.8).
3. THE Virtual_Light SHALL play no sound.
4. THE Virtual_Light SHALL open no socket and make no request.
5. THE Virtual_Light SHALL read no sign-in session and no browser storage.
6. THE Virtual_Light SHALL render from a Display_State alone, with no backend and no sign-in.
7. THE Virtual_Light SHALL be the same component in the Light_Window and in the small inline light of `control-room-ui` 13.2 and 14.2.

### Requirement 3: Open the Light_Window

**User Story:** As a judge, I want one click to open the light in front of me, so that I can see it at once next to the control room.

#### Acceptance Criteria

1. THE Control_Room SHALL show a button "Open virtual light" (shell rules in `control-room-ux` 1.5 to 1.7).
2. WHEN the Operator_User clicks "Open virtual light", THE Web_App SHALL open the Light_Window as a small popup window and not as a tab.
3. WHEN the Operator_User clicks "Open virtual light", THE Web_App SHALL bring the Light_Window to the front, whether it is new or already open.
4. WHEN the Light_Window loads, THE Light_Window SHALL bring itself to the front.
5. WHEN the Operator_User clicks "Open virtual light" while a Light_Window is open, THE Web_App SHALL reuse that window and open no second one.
6. WHEN the Light_Window opens, THE Web_App SHALL leave its position to the browser.
7. WHEN the Light_Window is opened, THE Web_App SHALL show the notice "Virtual light opened in its own window" for a few seconds.
8. IF the browser blocks the popup, THEN THE Web_App SHALL show a notice with a link that opens the Light_Window, and the Control_Room SHALL keep working.

### Requirement 4: Light_Window page

**User Story:** As a judge, I want a window that is only the light and its state in words, so that I read it from across the room.

#### Acceptance Criteria

1. THE Light_Window SHALL show the Virtual_Light filling most of the window.
2. THE Light_Window SHALL show a one-line English label of the Display_State: "Level 2", "Offline" or "No data".
3. THE Light_Window SHALL carry the same label in the window title.
4. THE Light_Window SHALL show a full-screen button.
5. WHILE no State_Message has arrived, THE Light_Window SHALL show no-data.
6. THE Light_Window SHALL open without a sign-in session.
7. THE Light_Window SHALL show the Display_State and its label only, with no incident data.

### Requirement 5: Light_Channel

**User Story:** As a judge, I want the window to follow the control room and say when it cannot, so that it never shows a false green.

#### Acceptance Criteria

1. WHEN the Display_State computed by the Control_Room changes, THE Control_Room SHALL send a State_Message.
2. WHILE a Control_Room tab is open, THE Control_Room SHALL send a State_Message every 5 seconds.
3. WHEN the Light_Window loads, THE Light_Window SHALL send a Hello_Message.
4. WHEN a Control_Room tab receives a Hello_Message, THE Control_Room SHALL answer at once with a State_Message of its current Display_State.
5. IF a State_Message reports offline, THEN THE Light_Window SHALL show offline.
6. IF no State_Message arrives for 15 seconds, THEN THE Light_Window SHALL show offline.
7. WHEN a State_Message arrives while the Light_Window shows offline, THE Light_Window SHALL show the Display_State of that message.
8. WHEN several State_Messages arrive, THE Light_Window SHALL apply the one with the newest `sentAt`.

### Requirement 6: Channel boundaries

**User Story:** As the owner, I want the light window to hold no data and no credentials, so that opening it on a shared screen leaks nothing.

#### Acceptance Criteria

1. THE State_Message SHALL carry the Display_State and `sentAt` only.
2. THE State_Message SHALL carry no incident id, summary, name or token.
3. IF a message on the Light_Channel does not have the shape of a State_Message or a Hello_Message, THEN THE Light_Window SHALL ignore it.
4. THE Light_Window SHALL open no Socket and make no request.
5. THE Light_Channel SHALL deliver messages only between pages of the same origin in the same browser.

## Open questions

None.
