# Implementation Plan: Virtual Light

## Overview

Build the Light_Window as an extra page of the `web/` build, in `web/virtual/beacon/`: scaffold and build flag, constants and pure functions, component and page, receiver, sound. Then the `web/src/` side: the flag read, the two light ports, the button and notices, the open calls, production wiring, the inline dot. Then the boundary test, the visual check and the plugin check. Section names refer to design.md. Beacon tests live in `web/virtual/beacon/tests/<area>/`; core tests in `web/tests/light/` and the existing `web/tests/` areas. Property tests use fast-check (already in `web/`), at least 100 runs, tagged `Feature: virtual-light, Property N`.

## Tasks

- [x] 1. Scaffold `web/virtual/beacon/`
  - [x] 1.1 Create the `web/virtual/beacon/` page and extend `web/vite.config.ts`, `web/vitest.config.ts` and `web/tsconfig.json`
    - Add `web/virtual/beacon/index.html` and `src/main.tsx`; per "Architecture" and "`web/vite.config.ts`, `vitest.config.ts`, `tsconfig.json`": `vite.config.ts` adds the page to `htmlInputs` and sets the compile-time Light_Flag from one `existsSync` check; `vitest.config.ts` includes `virtual/**/*.test.{ts,tsx}` and defines the flag (on by default); `tsconfig.json` includes `virtual`
    - Copy `.kiro/specs/virtual-light/examples/*.json` into `web/virtual/beacon/tests/support/`
    - _Requirements: 10.1, 10.3, 10.8, 4.6_

- [x] 2. Constants and pure pattern function
  - [x] 2.1 Implement the timing constants and `patterns.ts` in `web/virtual/beacon/src/`
    - Per "`web/virtual/beacon/src/` (Light_Window)": one pure function of (state, ms since state start), one constants file shared with the sound function, no random timing
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 2.2_
  - [x] 2.2 Write property test for state distinctness
    - **Property 1: Every state pair is distinct**
    - File `web/virtual/beacon/tests/patterns/distinct.property.test.ts`
    - **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 2.1**
  - [x] 2.3 Write property test for the level 3 flash cap
    - **Property 2: Level 3 flash cap**
    - File `web/virtual/beacon/tests/patterns/flash-cap.property.test.ts`
    - **Validates: Requirements 1.5**

- [x] 3. Beacon component and window page
  - [x] 3.1 Implement `BeaconLight` in `web/virtual/beacon/src/BeaconLight.tsx`
    - Dome, beam and three-segment level bar per wireframes `2a`, `2b`; beam rotates only at levels 2 and 3, on the pattern clock; no socket, no request, no storage, no sound
    - _Requirements: 2.3, 2.4, 2.5, 2.6, 11.1, 11.2, 11.3, 11.4, 11.5, 11.6_
  - [x] 3.2 Implement `LightWindowPage` in `web/virtual/beacon/src/LightWindowPage.tsx` and `main.tsx`
    - Light filling the window, state label, title `<label> — Sirenus light`, full-screen button, focus on load, dark background in every theme, no-data until the first message, outside the sign-in guard
    - _Requirements: 3.4, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8_
  - [x] 3.3 Write component tests for the page and the light
    - Six states render with no backend and no session; label, title, level bar segments, still beam at levels 0 and 1, no-data and offline
    - File `web/virtual/beacon/tests/components/light-window.test.tsx`
    - _Requirements: 2.6, 4.2, 4.3, 4.5, 4.7, 11.3, 11.4, 11.5_

- [x] 4. Receiver and offline timer
  - [x] 4.1 Implement `receiver.ts` in `web/virtual/beacon/src/`
    - Per "Light_Channel message shapes" and "Receiver": shape guard, Hello on start, newest `sentAt` wins
    - A State_Message with the same Display_State as the applied one leaves `stateStartedAt` unchanged; a different one sets it
    - The 15 s timer starts at the first accepted State_Message and resets on each accepted one; before it the window stays no-data and no timer runs; when it elapses the window shows offline and the next accepted message leaves offline
    - _Requirements: 1.8, 4.5, 5.2, 5.3, 5.5, 5.6, 5.7, 5.8, 6.1, 6.2, 6.3, 6.4, 6.5_
  - [x] 4.2 Wire the receiver into `LightWindowPage`
    - Display state and state start time come from the receiver; a new state restarts the pattern
    - _Requirements: 1.8, 4.5, 5.5, 5.7_
  - [x] 4.3 Write property test for message filtering
    - **Property 4: Channel shape filtering**
    - File `web/virtual/beacon/tests/receiver/shape.property.test.ts`
    - **Validates: Requirements 6.3**
  - [x] 4.4 Write property test for ordering and offline
    - **Property 5: Newest message wins, silence means offline**
    - Fake timers; includes "no-data and no timer before the first accepted message"; file `web/virtual/beacon/tests/receiver/order-offline.property.test.ts`
    - **Validates: Requirements 5.5, 5.6, 5.7, 5.8**
  - [x] 4.5 Write unit tests against the example files
    - The state and hello examples parse as accepted shapes; a Hello is posted on start; messages carry no incident data
    - File `web/virtual/beacon/tests/receiver/examples.test.ts`
    - _Requirements: 5.3, 6.1, 6.2_

- [x] 5. Sound
  - [x] 5.1 Implement `sound.ts` in `web/virtual/beacon/src/`
    - Pure list of beep start offsets for a state, from the same constants and clock as `patterns.ts` (see "Sound function")
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.8_
  - [x] 5.2 Implement `audio.ts` in `web/virtual/beacon/src/`
    - Per "AudioEngine": beeps scheduled once per state change on the `AudioContext` clock with gain steps, not gated per frame; cancel and gain 0 on state change or Mute; remaining beeps scheduled on Unmute; resume on click; one 2700 Hz oscillator at fixed volume
    - _Requirements: 8.6, 9.2, 9.5_
  - [x] 5.3 Wire sound and controls into `LightWindowPage`
    - "Click to turn on sound" while locked, "Mute"/"Unmute", mute off on reload, light never delayed by locked audio, ack does not stop the sound
    - _Requirements: 8.7, 9.1, 9.2, 9.3, 9.4, 9.5, 9.6_
  - [x] 5.4 Write property test for the sound schedule
    - **Property 3: Sound follows the light's clock**
    - File `web/virtual/beacon/tests/sound/schedule.property.test.ts`
    - **Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5, 8.8**
  - [x] 5.5 Write unit tests for the audio engine with a fake `AudioContext`
    - The fake records every scheduled gain time and value; assert per "AudioEngine": one scheduling per state change, nothing per frame, cancel plus gain 0 on state change and Mute, remaining beeps only on Unmute, 2700 Hz, suspended context shows the lock state, resume on click
    - File `web/virtual/beacon/tests/sound/audio.test.ts`
    - _Requirements: 8.6, 9.1, 9.2, 9.5_
  - [x] 5.6 Write component tests for the sound controls
    - Locked button, Mute/Unmute labels, mute reset on reload, light drawn while locked
    - File `web/virtual/beacon/tests/components/sound-controls.test.tsx`
    - _Requirements: 9.1, 9.3, 9.4, 9.6_
  - [x] 5.7 Write property test for same-state heartbeats
    - **Property 6: Heartbeats never restart the clock**
    - Example: level 3 heartbeats every 5 s for 90 s leave `stateStartedAt` unchanged and the sound off after 60 s; file `web/virtual/beacon/tests/receiver/heartbeat.property.test.ts`
    - **Validates: Requirements 1.8, 5.2, 8.3, 8.5**

- [x] 6. Control room side in `web/src/`
  - [x] 6.1 Implement the Light_Flag read in `web/src/light/virtual-flag.ts`
    - Per "Light_Flag read": one module exposes the compile-time flag; everything that depends on the Light_Window goes through it; no fetch, no manifest
    - _Requirements: 10.3, 10.4, 10.5, 10.8_
  - [x] 6.2 Write unit tests for the flag read
    - Flag on and off through the stubbed single read; no `fetch` is made in either case
    - File `web/tests/light/virtual-flag.test.ts`
    - _Requirements: 10.3, 10.4, 10.8_
  - [x] 6.3 Implement the `LightChannelPort` in `web/src/light/broadcast-channel-port.ts`
    - Per "Channel port": State_Message with `kind`, `state`, `level` and `sentAt` only, Hello filter, no session data
    - _Requirements: 5.1, 5.2, 5.4, 6.1, 6.2, 6.5, 10.7_
  - [x] 6.4 Implement the `LightWindowPort` in `web/src/light/window-port.ts`
    - Per "Window port": `window.open` with an empty address, the name `sirenus-light` and a `popup,width=…,height=…` features string on every call; navigate to the Light_Url only if the window's address is `about:blank`, otherwise focus only; `null` is reported as blocked, not thrown; position left to the browser
    - _Requirements: 3.2, 3.3, 3.5, 3.6, 3.8, 7.6_
  - [x] 6.5 Write unit tests for both ports
    - Fake `BroadcastChannel` and fake `window.open`; cases: new blank window navigates, existing window with another address is focused and not navigated (Control_Room reload), reuse without reload, blocked; the fake `window.open` receives the popup features on every call
    - The sent State_Message has the same keys and value types as `web/tests/light/support/state-message.json`; a Hello is answered with the current state
    - Files `web/tests/light/broadcast-channel-port.test.ts`, `web/tests/light/window-port.test.ts`
    - _Requirements: 3.2, 3.3, 3.5, 3.8, 5.1, 5.4, 6.2, 7.6_
  - [x] 6.6 Add the "opened" notice and extend the existing blocked notice in `web/src/app/Shell.tsx`
    - Reuse the existing blocked-popup alert slot, no second notice: show "The virtual light opened in its own window." for a few seconds after a successful open; the blocked text gets a link to the Light_Url; both texts in `web/src/text/ui-text.ts`
    - _Requirements: 3.7, 3.8_
  - [x] 6.7 Open the Light_Window as the first statement of `openDialog` in `web/src/app/DrillControl.tsx`
    - Per "Auto-open"; a failed drill start keeps the window open; no open from a socket event, timer or page load
    - _Requirements: 7.1, 7.3, 7.5, 7.6, 7.7_
  - [x] 6.8 Open the Light_Window as the first statement of `confirmDialog` in `web/src/app/Shell.tsx`
    - Per "Auto-open"; the Start dialog submit stays untouched
    - _Requirements: 7.2, 7.3, 7.4, 7.6, 7.7_
  - [x] 6.9 Change the existing "Open virtual light" button in `web/src/app/ShellParts.tsx` and `Shell.tsx`
    - `LightButton` and its phone-layout variant are hidden when the flag is off instead of disabled with a hint; no second button; click opens or fronts the window and shows the opened notice; update the existing tests that expect the disabled state
    - _Requirements: 3.1, 3.2, 3.3, 3.7, 3.8, 10.4_
  - [x] 6.10 Replace `interimLightPorts` in `web/src/app/production-deps.tsx`
    - Per "Wiring in `production-deps.tsx`": real channel and window ports when the flag is on, the existing never-throwing stand-ins when it is off
    - _Requirements: 10.4, 10.5, 10.7_
  - [x] 6.11 Rename `InterimLight` to a static inline dot in `web/src/light/`
    - Beacon colours, no blink, no rotation, no sound, no `AudioContext`; used in Overview and Incident
    - _Requirements: 2.7, 9.7, 11.6_
  - [x] 6.12 Write the import-boundary scan test
    - Scans the import lines of `web/src/` and `web/virtual/` and fails on any import across the line in either direction
    - File `web/tests/light/import-boundary.test.ts`
    - _Requirements: 10.2_
  - [x] 6.13 Write component tests for the wiring
    - Button present with the flag on and absent with it off (phone variant too); click order (open before any wait) in `DrillControl` and `Shell`; Start dialog opens no Light_Window; inline dot creates no audio
    - Files `web/tests/light/open-wiring.test.tsx`, `web/tests/light/inline-dot.test.tsx`
    - _Requirements: 2.7, 3.1, 7.1, 7.2, 7.3, 7.4, 7.5, 7.7, 9.7, 10.4_
  - [x] 6.14 Copy the example files into `web/tests/light/support/`
    - Copy `.kiro/specs/virtual-light/examples/*.json` so `web/src/` tests run against their own copy; the `web/virtual/beacon/` copy is task 1.1
    - _Requirements: 6.1, 6.2, 10.1_

- [x] 7. Visual check
  - [x] 7.1 Create the screenshot script in `web/virtual/beacon/scripts/shots.mjs`
    - Per "Visual check": posts fake State_Messages on a `BroadcastChannel`, captures the six states plus muted and audio-locked to `web/virtual/beacon/screenshots/`, and writes `web/virtual/beacon/screenshots/README.md` pairing each PNG with wireframe `2a` or `2b` in `docs/images/light-phone-wireframes/`, in the format of `web/screenshots/README.md`
    - _Requirements: 4.1, 11.1, 11.4, 11.5_

- [x] 8. Plugin check
  - [x] 8.1 Write tests that the Web_App works with the flag off
    - Flag off: no button, "Start drill" still starts a drill, no Light_Window opened, no `fetch` for it, no error
    - File `web/tests/light/plugin-boundary.test.tsx`
    - _Requirements: 10.4, 10.5, 10.8_

- [x] 9. Final checkpoint - Ensure all tests pass
  - Run `npx vitest run`, `npx tsc --noEmit` and `npm run build` once in `web/`, which covers `web/virtual/beacon/`
  - Manual step, not a Vitest test: move `web/virtual/` away, run `npm run build` and `npx vitest run` in `web/`, confirm both pass and `dist/` has no `virtual/` folder, then restore the folder
  - _Requirements: 10.6_
  - Ask the user if questions arise.

## Notes

None.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "4.1", "6.1", "6.3", "6.14"] },
    { "id": 2, "tasks": ["2.2", "2.3", "3.1", "4.3", "4.4", "5.1", "6.2", "6.4", "6.11"] },
    { "id": 3, "tasks": ["3.2", "4.5", "5.2", "5.4", "6.5", "6.6", "6.7", "6.10"] },
    { "id": 4, "tasks": ["3.3", "4.2", "5.5", "6.8"] },
    { "id": 5, "tasks": ["5.3", "5.7", "6.9", "8.1"] },
    { "id": 6, "tasks": ["5.6", "6.12", "6.13", "7.1"] }
  ]
}
```