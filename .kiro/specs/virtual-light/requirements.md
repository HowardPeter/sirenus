# Requirements Document

## Introduction

Module M7, virtual light. The Virtual_Light is the beacon on screen: the same six display states, colours and blink patterns as the beacon in `.kiro/specs/beacon-firmware/design.md` ("Patterns"), and the same buzzer sound as `.kiro/specs/beacon-rgb-buzzer/requirements.md` (Requirement 2). It opens in its own small window so a judge can put it next to the Control_Room, the way the real beacon sits on a desk. The Light_Window is a demo-only extra page of the Web_App build, in `web/virtual/beacon/` and served at `/virtual/beacon/index.html`. `web/vite.config.ts` (`htmlInputs`) builds it only if the page exists, and the same build sets the Light_Flag. Input is `docs/briefs/p5-virtual-light.md`; wireframes are `docs/images/light-phone-wireframes/` (`2a`, `2b`). This spec owns drawing the light, the Light_Window, its sound, the Light_Channel and the opening of the window. `control-room-ui` keeps computing the display state, sending it on the Light_Channel, and the small inline dot in Overview (13.2) and Incident (14.2). The "Open virtual light" button, the automatic opening and the blocked-popup notice are `control-room-ui` and `control-room-drill` screens; their behaviour is defined here. Requirement 17 of `control-room-ui` moves here; moved items are marked "(moved from control-room-ui 17.x)".

No backend, route or Terraform, and no new field in the incident event (`contracts/incident-event/v0`) or in a Timeline_Event. Out of scope: the virtual phone and judge mode (spec `virtual-phone`), MQTT in the browser, vibration, notifications, a mobile layout, more than one Light_Window, a light per incident in the Light_Window, sound in the Control_Room.

## Glossary

- **Virtual_Light**: The component that draws one Display_State.
- **Display_State**: One of level 0, level 1, level 2, level 3, no-data, offline.
- **Light_Window**: The small browser window, served by the page in `web/virtual/beacon/`, that shows the Virtual_Light and plays the Light_Sound.
- **Light_Url**: The address of the Light_Window, `/virtual/beacon/index.html`.
- **Light_Flag**: A build-time flag of the Web_App, on only when the page `web/virtual/beacon/index.html` exists at build time.
- **Light_Sound**: The buzzer beeps the Light_Window plays for a Display_State.
- **Mute**: A Light_Window setting that silences the Light_Sound.
- **Audio_Locked**: The state where the browser does not yet allow the Light_Window to play sound.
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
3. THE Virtual_Light SHALL play no sound; the Light_Sound belongs to the Light_Window only.
4. THE Virtual_Light SHALL open no socket and make no request.
5. THE Virtual_Light SHALL read no sign-in session and no browser storage.
6. THE Virtual_Light SHALL render from a Display_State alone, with no backend and no sign-in.
7. THE inline status dot in Overview and Incident SHALL be drawn by the Web_App as a static dot in the beacon colours, with no blink, no rotation and no sound.

### Requirement 3: Open the Light_Window by button

**User Story:** As a judge, I want a button that opens the light in front of me, so that I can bring it back when I closed or lost it.

#### Acceptance Criteria

1. WHILE the Light_Flag is on, THE Control_Room SHALL show a button "Open virtual light" in the sidebar (shell rules in `control-room-ux` 1.5 to 1.7).
2. WHEN the Operator_User clicks "Open virtual light", THE Web_App SHALL open the Light_Window as a small popup window and not as a tab.
3. WHEN the Operator_User clicks "Open virtual light", THE Web_App SHALL bring the Light_Window to the front, whether it is new or already open.
4. WHEN the Light_Window loads, THE Light_Window SHALL bring itself to the front.
5. WHEN the Web_App opens the Light_Window while one is open, THE Web_App SHALL reuse that window, open no second one and not reload it.
6. WHEN the Light_Window opens, THE Web_App SHALL leave its position to the browser.
7. WHEN the Light_Window is opened, THE Web_App SHALL show the notice "The virtual light opened in its own window." for a few seconds.
8. IF the browser blocks the popup, THEN THE Web_App SHALL show a notice with a link that opens the Light_Window, and the Control_Room SHALL keep working.

### Requirement 4: Light_Window page

**User Story:** As a judge, I want a window that is only the light and its state in words, so that I read it from across the room.

#### Acceptance Criteria

1. THE Light_Window SHALL show the Virtual_Light filling most of the window.
2. THE Light_Window SHALL show a one-line English label of the Display_State: "Level 2", "Offline" or "No data".
3. THE Light_Window SHALL carry the label in the window title in the form "<label> — Sirenus light".
4. THE Light_Window SHALL show a full-screen button.
5. WHILE no State_Message has arrived, THE Light_Window SHALL show no-data.
6. THE Light_Window SHALL be a separate page at the Light_Url, outside the sign-in guard of the Control_Room, that needs no sign-in session at all.
7. THE Light_Window SHALL show the Display_State and its label only, with no incident data.
8. THE Light_Window SHALL use a dark background in every theme.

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
4. THE Light_Window SHALL open no Socket, make no request and hold no data except the Display_State it receives.
5. THE Light_Channel SHALL deliver messages only between pages of the same origin in the same browser.

### Requirement 7: Automatic opening

**User Story:** As a judge who does not know the windows exist, I want the light to appear when I start, so that I see it without looking for a button.

#### Acceptance Criteria

1. WHEN the Operator_User clicks "Start drill" in the top bar, THE Web_App SHALL open the Light_Window.
2. WHEN the Operator_User confirms the shared-demo welcome dialog, THE Web_App SHALL open the Light_Window.
3. WHEN the Web_App opens the Light_Window from a click, THE Web_App SHALL do so first in the click handler, before any wait or state update.
4. WHEN the Operator_User clicks "Start" in the Start dialog, THE Web_App SHALL leave the popup of that click to the virtual phone (spec `virtual-phone`) and open no Light_Window.
5. IF the drill start then fails, THEN THE Web_App SHALL keep the Light_Window open.
6. WHEN the Light_Window is already open, THE Web_App SHALL bring it to the front on these clicks and not reload it.
7. THE Web_App SHALL open the Light_Window only from a click, and not on a Socket event, a timer or a page load.

### Requirement 8: Light_Window sound

**User Story:** As a judge, I want the beacon's buzzer in the window, so that the alarm is heard as well as seen.

#### Acceptance Criteria

1. WHILE the Display_State is level 0, level 1, no-data or offline, THE Light_Window SHALL play no sound.
2. WHILE the Display_State is level 2, THE Light_Window SHALL play a 100 ms beep every 1000 ms for the first 30 seconds of that state, and then stay silent.
3. WHILE the Display_State is level 3, THE Light_Window SHALL play a 100 ms beep every 334 ms for the first 60 seconds of that state, and then stay silent.
4. THE Light_Window SHALL start each beep together with a red flash of the Virtual_Light, on the same clock as the pattern.
5. WHEN the Display_State changes, THE Light_Window SHALL restart the beeps of the new Display_State from zero.
6. THE Light_Window SHALL play every beep as a 2700 Hz tone at one fixed volume.
7. WHEN an incident is acknowledged, THE Light_Window SHALL keep its Light_Sound until the time limit or a state change.
8. THE Light_Sound SHALL contain no random timing.

### Requirement 9: Sound controls and exclusivity

**User Story:** As a judge, I want to silence the sound and to unlock it when the browser blocks it, so that I control what I hear.

#### Acceptance Criteria

1. WHILE the Light_Window is Audio_Locked, THE Light_Window SHALL show the button "Click to turn on sound".
2. WHEN the Operator_User clicks "Click to turn on sound", THE Light_Window SHALL unlock sound for the life of that window.
3. WHILE the Light_Window is Audio_Locked, THE Light_Window SHALL keep drawing the Virtual_Light without delay.
4. THE Light_Window SHALL show a button "Mute" while sound is on and "Unmute" while Mute is set.
5. WHEN the Operator_User clicks "Mute", THE Light_Window SHALL stop the Light_Sound until "Unmute" is clicked.
6. WHEN the Light_Window is reloaded, THE Light_Window SHALL start with Mute off.
7. THE Control_Room and the inline status dot SHALL play no sound.

### Requirement 10: Location and discovery

**User Story:** As the owner, I want the light to be a demo prop that the core does not depend on, so that the core works with it removed.

#### Acceptance Criteria

1. THE Light_Window page SHALL live in `web/virtual/beacon/`, be built as an extra page of the Web_App build only if it exists, and be served at the Light_Url.
2. THE Web_App SHALL import nothing from `web/virtual/`, and `web/virtual/` SHALL import nothing from the Web_App source in `web/src/`.
3. WHEN the Web_App is built with the page present, THE build SHALL set the Light_Flag on, and otherwise off.
4. WHILE the Light_Flag is off, THE Web_App SHALL hide the button "Open virtual light" and open no Light_Window on any click.
5. WHILE the Light_Flag is off, THE Web_App SHALL work as it does with the flag on in every other respect.
6. WHEN `web/virtual/` is deleted, THE Web_App SHALL still build, pass its own tests and work, with no "Open virtual light" button.
7. WHEN the Control_Room runs in production, THE Control_Room SHALL send its real Display_State on the Light_Channel, so that the Light_Window receives it.
8. THE Web_App SHALL make no request to find the Light_Window.

### Requirement 11: Beacon look in the Light_Window

**User Story:** As a judge, I want the light to look like a beacon, so that it reads as the real device (wireframes `2a`, `2b`).

#### Acceptance Criteria

1. THE Light_Window SHALL draw the Virtual_Light as a glass dome with a beam.
2. WHILE the Display_State is level 2 or level 3, THE Light_Window SHALL rotate the beam, with its flashes following the pattern of 1.4 or 1.5.
3. WHILE the Display_State is level 0, level 1, no-data or offline, THE Light_Window SHALL keep the beam still.
4. THE Light_Window SHALL show a level bar of three segments, lit up to the current level.
5. WHILE the Display_State is no-data or offline, THE Light_Window SHALL show all three segments of the level bar off.
6. THE Light_Window SHALL keep the rotation inside the Light_Window and not in the inline status dot.

## Open questions

None.
