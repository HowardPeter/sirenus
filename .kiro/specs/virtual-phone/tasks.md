# Implementation Plan: Virtual Phone

## Overview

Pin the channel messages first, then the Phone_Window in `web/virtual/phone/` (reducer, page), then the Phone_Relay and opening in `web/src/`, then the Ack handler change and the Audio_Handler in `demo-harness/`, then the build flag, visual check and plugin check. Section names refer to design.md. Phone tests live in `web/virtual/phone/tests/<area>/`; relay tests in `web/tests/virtual-phone/`; Audio_Handler tests in `demo-harness/tests/operator-audio/`; Ack tests in `services/tests/ack-api/`. Property tests use fast-check, at least 100 runs, tagged `Feature: virtual-phone, Property N`. Neither `web/src/` nor `web/virtual/` imports the other.

## Tasks

- [x] 1. Channel message examples
  - [x] 1.1 Create one example file per message in `.kiro/specs/virtual-phone/examples/`
    - Per "Phone_Channel messages (catalogue)": eight files; `audio-reply.json` shows the failure shape and the success fields except `bytes`
    - _Requirements: 8.7, 8.9_
  - [x] 1.2 Copy the examples into the test support folders of `web/virtual/phone/tests/support/` and `web/tests/virtual-phone/support/`
    - Each app tests against its own copy
    - _Requirements: 8.7_

- [x] 2. Phone state machine
  - [x] 2.1 Implement the message shapes and parser in `web/virtual/phone/src/messages.ts`
    - Unknown `kind`, missing or extra field gives "ignore"
    - _Requirements: 8.7, 8.9_
  - [x] 2.2 Implement the pure reducer in `web/virtual/phone/src/phone-machine.ts`
    - Per "Phone_Window": states Waiting, Ringing, In_Call, Missed, Result, Closed; one followed Incident; no ring timer; 8 s key wait armed only after audio ends or fails; one `ack-request` per call; Replays_Left 0 to 3; link watchdog; commands out
    - _Requirements: 3.2, 3.3, 3.7, 3.8, 3.9, 4.3, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 5.1, 5.2, 5.3, 5.4, 5.5, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.8, 6.9, 7.3, 7.4, 7.5, 7.8, 11.1, 11.2, 11.3, 11.4, 11.5, 12.3, 12.4_
  - [x] 2.3 Write property test for one followed Incident
    - **Property 1: The phone follows at most one Incident**
    - File `web/virtual/phone/tests/machine/follow.property.test.ts`
    - **Validates: Requirements 3.2, 3.3, 6.6**
  - [x] 2.4 Write property test for the ring lifetime
    - **Property 2: Ringing ends only by Decline or the listed events, never by a tick**
    - File `web/virtual/phone/tests/machine/ring.property.test.ts`
    - **Validates: Requirements 3.7, 3.8, 3.9**
  - [x] 2.5 Write property test for Tier and unacknowledged handling
    - **Property 3: A rung Tier never rings again; no ring after `unacknowledged`**
    - File `web/virtual/phone/tests/machine/tier.property.test.ts`
    - **Validates: Requirements 6.2, 6.8, 6.9**
  - [x] 2.6 Write property test for ack count and replays
    - **Property 4: At most one `ack-request` per call; Replays_Left in 0 to 3**
    - File `web/virtual/phone/tests/machine/keys.property.test.ts`
    - **Validates: Requirements 4.3, 4.4, 4.5, 6.3**
  - [x] 2.7 Write property test for the key wait
    - **Property 5: The 8 s key wait never runs while audio plays**
    - Fake clock; file `web/virtual/phone/tests/machine/key-wait.property.test.ts`
    - **Validates: Requirements 4.8, 4.9, 11.1, 11.2, 11.5**
  - [x] 2.8 Write property test for other keys
    - **Property 6: A key other than 1 or 9 changes nothing**
    - File `web/virtual/phone/tests/machine/other-keys.property.test.ts`
    - **Validates: Requirements 4.7**
  - [x] 2.9 Write property test for result lines
    - **Property 8: The screen matches the ack result, "You pressed 1." only after this phone's key 1**
    - File `web/virtual/phone/tests/machine/result.property.test.ts`
    - **Validates: Requirements 5.1, 5.2, 5.3, 5.5**
  - [x] 2.10 Write property test for the offline notice
    - **Property 9: The notice shows only while Waiting and any relay message clears it**
    - Fake clock; file `web/virtual/phone/tests/machine/notice.property.test.ts`
    - **Validates: Requirements 7.3, 7.4, 7.5, 7.8**
  - [x] 2.11 Write property tests for shape filtering and examples
    - **Property 12: Unknown shapes are ignored with no reply; each example parses as its own `kind`**
    - File `web/virtual/phone/tests/machine/shape.property.test.ts`
    - **Validates: Requirements 8.7**
  - [x] 2.12 Write property test for joining a call in progress
    - **Property 10 (phone side): A Waiting phone rings for a `hello-reply` Current_Call; other states ignore it**
    - File `web/virtual/phone/tests/machine/join.property.test.ts`
    - **Validates: Requirements 12.3, 12.4**

- [x] 3. Phone_Window page
  - [x] 3.1 Create the page scaffold: `web/virtual/phone/index.html`, `main.tsx`, own text file and local stylesheet
    - Per "Phone_Window": own Mantine provider; no import from `web/src/`
    - _Requirements: 10.5, 10.6_
  - [x] 3.2 Implement the channel adapter and audio element wiring in `web/virtual/phone/src/`
    - `BroadcastChannel` `sirenus-phone`, `hello` on load and after a relay gap, timers from commands, audio bytes kept for replays, ring sound tried once; no Socket, request or storage
    - _Requirements: 3.6, 4.1, 7.1, 7.5, 8.8_
  - [x] 3.3 Implement the handset UI per wireframes `2c`, `2d`, `2e`
    - Handset, ring pulse under 3 per second, keypad open with a ring on keys 1 and 9 only, Decline, Answer, Hang up, title `<state> — Sirenus phone`, `focus()` on load
    - _Requirements: 1.3, 3.1, 3.4, 3.5, 4.2, 10.1, 10.2, 10.3, 10.4_
  - [x] 3.4 Write component tests for the page
    - Every state renders with no backend; title per state; throwing stubs for `fetch`, `WebSocket` and storage prove 8.8
    - File `web/virtual/phone/tests/components/phone-window.test.tsx`
    - _Requirements: 3.1, 3.4, 4.2, 8.8, 10.1, 10.2, 10.3, 10.4_

- [x] 4. Phone_Relay in `web/src/virtual-phone/`
  - [x] 4.1 Implement the Current_Call derivation and the forwarding filter
    - Per "Phone_Relay": five types, each once by Incident_Id and sequence; latest `call_requested` with no later end event
    - _Requirements: 7.6, 12.1, 12.2_
  - [x] 4.2 Write property test for Current_Call
    - **Property 10: Current_Call derivation**
    - File `web/tests/virtual-phone/current-call.property.test.ts`
    - **Validates: Requirements 12.1, 12.2**
  - [x] 4.3 Write property test for forwarding
    - **Property 11: The relay forwards only the five types, each once**
    - File `web/tests/virtual-phone/forward.property.test.ts`
    - **Validates: Requirements 7.6**
  - [x] 4.4 Implement the Ack result mapping and the ack request in `web/src/virtual-phone/`
    - Call the existing Ack client with `channel` `phone` and the Incident_Id only; 10 s timeout, no retry
    - _Requirements: 5.6, 5.7, 8.5, 8.6_
  - [x] 4.5 Write property test for the result mapping
    - **Property 7: Ack answers map to the four results; anything else is `error`**
    - File `web/tests/virtual-phone/ack-result.property.test.ts`
    - **Validates: Requirements 5.6, 5.7, 8.6**
  - [x] 4.6 Implement the audio request in `web/src/virtual-phone/`
    - Fetch from `operatorAudioUrl` with the session; the HTTP API has already decoded the base64 body, so read `response.arrayBuffer()` with no base64 decoding (mime from `Content-Type`); send a failure reply on error
    - Test: `web/tests/virtual-phone/audio-request.test.ts` with a fake binary `Response`
    - _Requirements: 8.3, 8.4_
  - [x] 4.7 Implement the relay runtime: lock, channel, heartbeat worker, `hello` reply
    - `navigator.locks` `sirenus-phone-relay`, `heartbeat.worker.ts` every 4 s as in `light-sender.ts`, events from the existing timeline intake, no second Socket
    - _Requirements: 7.2, 7.6, 7.7, 7.9, 8.1, 8.2, 12.1, 12.2_
  - [x] 4.8 Write property test for message content
    - **Property 13: No message field holds a phone number, token, wait handle or summary; `ack-request` leads to `channel` `phone`**
    - File `web/tests/virtual-phone/privacy.property.test.ts`
    - **Validates: Requirements 8.5, 8.9**
  - [x] 4.9 Write unit tests for the relay
    - Fake `navigator.locks` (one holder, handover), fake channel, `hello` reply with and without a call, heartbeat period, Ack button sends no `channel`
    - Files `web/tests/virtual-phone/relay.test.ts`, `web/tests/virtual-phone/ack-button.test.tsx`
    - _Requirements: 7.2, 7.7, 8.1, 8.2, 8.10, 12.1, 12.2_

- [x] 5. Availability and opening in `web/`
  - [x] 5.1 Extend `web/src/data/live/drill-config.ts` with the optional `operatorAudioUrl`
    - Valid https only; missing or invalid means unavailable, never an error
    - _Requirements: 2.2, 10.8_
  - [x] 5.2 Add the Phone_Flag constant and extra build input in `web/vite.config.ts`
    - Page added as an input and flag set only if `web/virtual/phone/index.html` exists; dev server serves the page with no proxy
    - Also in `web/vitest.config.ts`: `include` adds `virtual/**/*.test.{ts,tsx}`, and the Phone_Flag constant is defined for Vitest, with tests for both flag values; in `web/tsconfig.json`: `include` adds `virtual`
    - If `virtual-light` has landed, reuse its changes to these two files and add only the Phone_Flag (see `docs/briefs/p5-virtual-light.md`, "Tests and types")
    - _Requirements: 10.5, 10.7_
  - [x] 5.3 Implement the `PhoneWindowPort` in `web/src/virtual-phone/window-port.ts`
    - `window.open` with name `sirenus-phone` and popup features on every call; navigate only when `about:blank`; right edge against the Control_Room window; returns blocked on `null`
    - _Requirements: 1.2, 1.4, 1.5, 2.4, 2.5_
  - [x] 5.4 Open the Phone_Window as the first statement of the submit handler in `web/src/app/StartDialog.tsx`
    - Before `await drill.start(...)`; blocked notice with link, start still sent; a failed start keeps the window; only when Phone_Available
    - _Requirements: 1.1, 1.6, 1.7, 1.8, 1.9, 10.8_
  - [x] 5.5 Add the "Open virtual phone" button below "Open virtual light" and the 5 s notice
    - Hidden when not Phone_Available; texts in `web/src/text/ui-text.ts`
    - _Requirements: 2.1, 2.2, 2.3, 2.6, 2.7_
  - [x] 5.6 Start the relay in production wiring only when Phone_Available
    - Otherwise no lock, no channel and no worker
    - _Requirements: 10.8, 10.10_
  - [x] 5.7 Write unit and component tests for opening and availability
    - Port cases (new, reuse, `about:blank`, blocked, focus); first-statement order in `StartDialog.tsx`; button present or hidden; notice text and 5 s; `operatorAudioUrl` parse; no request to find the window
    - Files `web/tests/virtual-phone/window-port.test.ts`, `web/tests/virtual-phone/open-wiring.test.tsx`, `web/tests/virtual-phone/drill-config.test.ts`
    - _Requirements: 1.1, 1.4, 1.6, 1.7, 1.8, 1.9, 2.1, 2.2, 2.4, 2.6, 2.7, 10.8, 10.10_

- [x] 6. Ack handler
  - [x] 6.1 Accept `channel` `phone` on the signed-in route in `services/ack-api/handler.ts`
    - Per "Ack handler": absent or `web` records `web`, `phone` records `phone`, other values are a client error with no Timeline_Event; IAM route unchanged
    - _Requirements: 9.6_
  - [x] 6.2 Write property test for the channel parse
    - **Property 16: Signed-in route channel values**
    - Update the existing `handler.test.ts` and `jwt-route` tests that expect a forced `web`; file `services/tests/ack-api/phone-channel.property.test.ts`
    - **Validates: Requirements 9.6**

- [x] 7. Audio_Handler in `demo-harness/`
  - [x] 7.1 Implement `demo-harness/src/operator-audio.ts`
    - Per "Audio_Handler": read-only incident and `call_requested` read, `buildScript` from `services/shared/operator-script.ts`, `parseVoiceConfig`, Polly SSML MP3, status table, bounded in-memory cache, no writes
    - _Requirements: 9.1, 9.2, 9.3, 9.5_
  - [x] 7.2 Add the `operator-audio` bundle to `demo-harness/esbuild.config.mjs`
    - _Requirements: 9.1_
  - [x] 7.3 Write property test for status mapping
    - **Property 14: Status and body per Incident state**
    - Mock store and mock Polly; file `demo-harness/tests/operator-audio/status.property.test.ts`
    - **Validates: Requirements 9.1, 9.2, 9.3, 9.4**
  - [x] 7.4 Write property test for cache and script inputs
    - **Property 15: One Polly call per Incident and Tier; elapsed seconds from the `call_requested` time; no SSM roster or phone number read**
    - File `demo-harness/tests/operator-audio/cache.property.test.ts`
    - **Validates: Requirements 9.1, 9.5**

- [x] 8. Visual check
  - [x] 8.1 Create the screenshot script in `web/virtual/phone/scripts/shots.mjs`
    - Per "Visual check": fake messages on a `BroadcastChannel`; captures every state of `2c`, `2d`, `2e` plus Missed and the notice to `web/virtual/phone/screenshots/`, with a README pairing each PNG with its wireframe in the format of `web/screenshots/README.md`
    - _Requirements: 10.1, 10.2, 10.3, 10.4_

- [x] 9. Plugin check
  - [x] 9.1 Write a test that the Web_App works without the phone
    - Not Phone_Available: no button, no popup, no relay, drill start unchanged; no import between `web/src/` and `web/virtual/`
    - File `web/tests/virtual-phone/plugin-boundary.test.tsx`
    - _Requirements: 10.6, 10.8, 10.9_

- [x] 10. Final checkpoint - Ensure all tests pass
  - `web/virtual/phone/` has no package of its own. Run `npx vitest run`, `npx tsc --noEmit` and the build from `web/` (they cover `web/virtual/`), and `npx vitest run` and `npx tsc --noEmit` in `services/` and `demo-harness/`; build `web/` with `web/virtual/` moved away, check the flag is off, and restore it; ask the user if questions arise.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "2.1", "4.1", "4.4", "4.6", "5.1", "5.2", "5.3", "6.1", "7.1"] },
    { "id": 2, "tasks": ["2.2", "2.11", "4.2", "4.3", "4.5", "4.7", "6.2", "7.2", "7.3", "7.4"] },
    { "id": 3, "tasks": ["2.3", "2.4", "2.5", "2.6", "2.7", "2.8", "2.9", "2.10", "2.12", "3.1", "4.8", "4.9", "5.4", "5.5", "5.6"] },
    { "id": 4, "tasks": ["3.2", "5.7"] },
    { "id": 5, "tasks": ["3.3"] },
    { "id": 6, "tasks": ["3.4", "8.1", "9.1"] }
  ]
}
```
