# Design Document

## Overview

The Virtual_Phone lets a judge play the on-call. It rings on `call_requested`, plays the Script of The Operator and takes key 1 (ack) and key 9 (replay), with no Amazon Connect call. Three parts:

- **Phone_Window**: an extra page of the `web/` build, in `web/virtual/phone/`, served at the Phone_Url. It has no sign-in, no Socket, no request and no storage (8.8). It speaks only on the Phone_Channel.
- **Phone_Relay**: the Control_Room end of the channel, in `web/src/virtual-phone/`. It forwards timeline events, fetches audio and sends acks, always with the session of the Control_Room.
- **Audio_Handler**: a small Lambda in `demo-harness/src/operator-audio.ts` (own bundle `operator-audio`, tests in `demo-harness/tests/`). It imports `buildScript` from `services/shared/operator-script.ts`, so the dependency runs demo to core only and nothing in `services/` imports `demo-harness/`. It returns the Call_Audio, with the Voice_Config of `voice-operator`.

The change to the Ack handler is small and sits in `services/ack-api/handler.ts`. Requirement IDs refer to `requirements.md` in this folder. Briefs: `docs/briefs/p5-virtual-phone.md`, `docs/briefs/p5-virtual-phone-infra.md` and `docs/briefs/p5-virtual-light.md`. Wireframes: `docs/images/light-phone-wireframes/` (`2c`, `2d`, `2e`). The infra of the Audio_Handler (Lambda, role, route, `operatorAudioUrl`) is described in `docs/briefs/p5-virtual-phone-infra.md` and is not part of this spec; the audio route is on the Drill API, so `services/` and `infra/core` gain nothing for audio (plugin rule).

## Architecture

```mermaid
flowchart LR
  subgraph cr [web/src - Control_Room tab holding the lock]
    SOCK[existing timeline intake] --> REL[Phone_Relay]
    REL -->|fetch with session| AUD[(Audio_Handler route)]
    REL -->|Ack client, channel phone| ACK[(Ack_API browser route)]
  end
  CH[(BroadcastChannel sirenus-phone)]
  subgraph ph [web/virtual/phone - Phone_Window]
    NET[channel adapter] --> SM[phone state machine]
    SM --> UI[handset, keypad, audio element]
  end
  REL <--> CH
  CH <--> NET
```

- **One page in the `web/` build, no import either way between `web/virtual/` and `web/src/`** (10.5, 10.6). The seam is the message shapes and the Phone_Url. Reason: deleting `web/virtual/` must leave `web/` building and working (10.9), and a shared module would couple them. Being an extra page of the web build also lets the dev server serve it with no proxy and keeps the same origin that `BroadcastChannel` needs.
- **The phone is a prop, the relay is a seam.** The relay lives in `web/src/` but starts only when Phone_Available (10.8). Without it, nothing opens, no lock is taken and no channel exists.
- **Phone_Flag is a build-time constant.** `web/vite.config.ts` adds `web/virtual/phone/index.html` as an extra input only if the file exists, and sets the constant from the same check (10.5, 10.7). Reason: a runtime probe would need a request (10.10) and could drift from what the build contains.
- **Phone_Available needs two facts**: the Phone_Flag and a valid https `operatorAudioUrl` in the Drill_Config. `web/src/data/live/drill-config.ts` is extended to carry that optional field; a missing or invalid value means unavailable and never an error (2.2, 10.8). The Phone_Url is a fixed path, so no `virtual.json` field is needed.
- **The phone never reads Call_Mode** (introduction). The relay forwards what the timeline holds; `notify-call` writes `call_requested` in `stub` and `real` alike.
- **Light and phone are independent.** The top-bar click opens the light and the dialog submit opens the phone, so one click opens at most one popup (1.1).

## Components and Interfaces

### Phone_Channel messages (catalogue)

The channel is a `BroadcastChannel` named `sirenus-phone` (same origin, no server, no infra). No versioned contract exists for browser-only messages, so the shapes are pinned by one example file each in `.kiro/specs/virtual-phone/examples/`. `web/src/virtual-phone/` and `web/virtual/phone/` each keep a copy under their own test fixtures and each parse it in a test, as in `virtual-light`. Each message has a `kind`. A message with an unknown `kind`, a missing field or an extra field outside the shape is ignored by both ends without a reply (8.7).

| Message | Direction | Purpose | Example file |
| --- | --- | --- | --- |
| `hello` | phone to relay | Ask for a reply and the Current_Call (7.1, 12) | `hello.json` |
| `hello-reply` | relay to phone | Reply within 1 s, with the Current_Call as a Call_Event or none (7.2, 12.1, 12.2) | `hello-reply.json` |
| `heartbeat` | relay to phone | Proves a relay exists, at least every 5 s (7.7) | `heartbeat.json` |
| `call-event` | relay to phone | One of the five timeline types, with Incident_Id, time, optional Tier, name and role (7.6) | `call-event.json` |
| `audio-request` | phone to relay | Ask for the Call_Audio of an Incident and Tier, with a request id (4.1) | `audio-request.json` |
| `audio-reply` | relay to phone | Success with bytes and mime, or failure with no bytes (8.3, 8.4) | `audio-reply.json` |
| `ack-request` | phone to relay | Key 1, with a request id and the Incident_Id (4.3) | `ack-request.json` |
| `ack-result` | relay to phone | One of `acked`, `already_acked`, `not_waiting`, `error` (5.6, 5.7) | `ack-result.json` |

- **No field can carry a phone number, token, wait handle or summary** (8.9). The Call_Event holds only the fields listed in 7.6 and the on-call name and role, which the timeline already shows.
- **The audio bytes cannot sit in a JSON file.** `audio-reply.json` shows the failure shape and the success fields except `bytes`; the tests add a small buffer for the success case.
- **Heartbeat is its own message.** Reason: the phone must tell "no relay" from "no call", and a heartbeat that carried calls would make every join depend on timing.

### Phone_Window (`web/virtual/phone/`)

- **Own text and look.** All words are in one file in `web/virtual/phone/` (not `web/src/text/ui-text.ts`, which it must not import). The page uses Mantine with its own provider and a small local stylesheet, with the handset drawn as in `2c`/`2d`/`2e` (10.2 to 10.4). Reason: the repo has one component library, and the theme of the Control_Room belongs to `web/src/`.
- **One state machine, written as a pure reducer.** Inputs are channel messages, button and key presses, audio events and timer ticks; the output is a screen state plus commands (play, stop, arm or clear a timer, post a message). The React page only renders the state and executes commands. Reason: every rule of requirements 3 to 7, 11 and 12 becomes testable without a browser, with a fake clock.
- **States:** Waiting, Ringing, In_Call, Missed, Result (acked, too late, could not acknowledge) and Closed. Result stays on screen until `closed` moves the phone to Closed, which shows "Incident closed" and returns to Waiting after 5 s (6.4, 6.5); there is no direct Result to Waiting step. The "Open the control room" notice is an overlay that exists only in Waiting (7.3, 7.8).

```mermaid
stateDiagram-v2
  [*] --> Waiting
  Waiting --> Ringing: call_requested or hello-reply with Current_Call
  Ringing --> In_Call: Answer
  Ringing --> Missed: Decline, escalated, unacknowledged
  In_Call --> Result: ack-result, acked from elsewhere
  In_Call --> Missed: Hang up, 8 s with no key, escalated, unacknowledged
  Missed --> Ringing: call_requested for a new Tier, same Incident
  Result --> Closed: closed, shows Incident closed (6.4)
  Missed --> Closed: closed (6.4)
  Ringing --> Closed: closed
  In_Call --> Closed: closed
  Closed --> Waiting: after 5 s (6.5)
```

- **Following one Incident.** The phone follows the Incident of the call that rang it and ignores Call_Events of any other Incident until it returns to Waiting (6.6). It accepts `call_requested` only in Waiting, or in Missed for the same Incident with a Tier it has not yet rung (3.2, 3.3, 6.2). Reason: the timeline can resend an event after a Socket reconnect, and a repeated Tier must not ring twice. In Closed (5 s) the phone is not Waiting, so a call for another Incident in that window is ignored; this is rare and keeps 3.3 literal.
- **Unacknowledged ends the chase.** After `unacknowledged` the phone stays Missed and ignores `call_requested` until `closed` (6.8, 6.9). Reason: the engine rings no third time, so any `call_requested` seen then is stale.
- **Ring lifetime has no timer** (3.8, 3.9). It ends only by Decline, or by `escalated`, `unacknowledged`, `acked` or `closed` for the followed Incident. Reason: the Tier_Wait of the engine is the only clock, and a second clock in the phone could disagree with it ("Fear is data"). The visual ring is a slow pulse of the handset at no more than 1 per second, under the 3 per second cap (3.5); the ring sound is tried once with `play()` and silently skipped if the browser refuses (3.6).
- **The 8 s key wait starts when the audio ends**, never earlier and never while audio plays (4.8, 11.1, 11.2). One timer is armed on each `ended` event and cleared on key 1 or 9, Hang up or a new play. A key other than 1 or 9 neither acts nor touches the timer (4.7). Reason: `voice-operator` 5.7 measures the wait after the message, and a wait started at Answer would cut a long Script.
- **Replays.** Replays_Left starts at 3 per ring (6.3). Key 9 with replays left restarts the audio and decrements; at 0 it does nothing (4.4, 4.5). The third replay shows the last-replay line and hangs up on `ended` with no key wait (4.6). Reason: `voice-operator` 5.6 limits the Script to four plays.
- **Audio failure keeps the call** (4.9, 11.4, 11.5): after 10 s with no audio, or on a failure reply, the phone shows "Audio could not play", keeps the keypad active so key 1 still acks, and arms the same 8 s key wait. Reason: the judge must always be able to ack, as with the Ack button.
- **Key 1 sends exactly one `ack-request` per call.** The phone then ignores keys until the result and arms its own 10 s timer; a result for an older request id is dropped (4.3, 5.4). Reason: the relay also times out at 10 s but starts later, so the phone decides first, and a late `acked` cannot flip the screen to an error afterwards.
- **Ack from elsewhere.** `acked` for the followed Incident while Ringing or In_Call, with no key 1 sent from this phone, stops audio or ring and shows the acknowledged line without "You pressed 1." (5.5).
- **Link watchdog.** The window sends `hello` on load. If no relay message arrives within 5 s of load, or none for 15 s after the last one, it shows the notice while Waiting and nothing otherwise (7.3, 7.4, 7.8). Any relay message clears the notice within 1 s and makes the phone send `hello` again (7.5). Reason: the Current_Call is only in the hello reply, so a phone that recovers from a relay gap would otherwise miss a call already ringing (12.3). The 15 s timer restarts on every relay message, as the light does.
- **Window title** is set from the state on every change (10.1).

### Phone_Relay (`web/src/virtual-phone/`)

- **One relay tab, by Web Lock.** Each Control_Room tab asks `navigator.locks` for `sirenus-phone-relay` and starts the relay only when granted. A closing tab releases the lock and the browser grants it to the next queued tab, well inside 5 s (8.1, 8.2). Reason: the lock needs no coordination code, and an ack runs once because only one tab ever answers an `ack-request`. A duplicate ack would be harmless (`already_acked`) but would double the audio and ack requests.
- **Events come from the existing timeline intake** that already feeds the light sender (`web/src/app/live-state.tsx`, `subscribeEvents`). The relay opens no second Socket. It forwards only the five types, each once, keyed by Incident_Id and event sequence, so a reconnect refetch does not resend. It forwards at receipt, which meets the 2 s bound (7.6). Events already held when a tab takes the lock are not replayed; a phone that needs them asks with `hello`.
- **A relay handover can lose an event** that arrives in the gap between holders. The new holder forwards from its first live event, and the phone's next `hello` or the next Tier_Wait step repairs the state. This is accepted for a demo prop.
- **Current_Call is derived from the timelines the Control_Room already holds** for open Incidents: the latest `call_requested` with no later `acked`, `escalated`, `unacknowledged` or `closed`. The relay includes it in the `hello-reply` as a Call_Event, or includes none (12.1, 12.2).
- **Heartbeat every 4 s, from the same Web Worker mechanism as `web/src/light/light-sender.ts`** (`heartbeat.worker.ts`, one worker per relay). Reason: a background tab throttles main-thread timers, and 4 s leaves margin under the 5 s promise of 7.7 (7.9).
- **Audio request.** The relay fetches from `operatorAudioUrl` of the Drill_Config, never from `config.json`, using the session of the tab like every other API call, reads the reply as raw MP3 bytes with `response.arrayBuffer()`, and replies with bytes and mime, or with a failure (8.3, 8.4). The relay never base64-decodes. Reason: the Audio_Handler sets `isBase64Encoded` true, so the HTTP API decodes the body and the browser receives `audio/mpeg` bytes. The phone keeps the bytes for its replays, so a replay needs no new request.
- **Ack request.** The relay calls the existing Ack client of the Ack button with `channel` `phone`, with the Incident_Id only and no Tier. Reason: the Ack button sends no Tier either, so a phone ack lands on whichever Tier is waiting, and `escalation-engine` 5.6 gives one outcome in a race. It maps the answers "acked", "already acked" and "not waiting" to the matching result, and anything else, a rejection or 10 s of silence to `error`, with no retry (5.6, 5.7, 8.5, 8.6). The Ack button is unchanged and sends no `channel` (8.10).
- **Opening (`window-port.ts`).** `window.open` is called with the name `sirenus-phone` and a popup feature string on every call, not only the first. The window is navigated only when its address is still `about:blank`; otherwise it is only focused. Reason: this keeps a call alive across a second Start and across a Control_Room reload, where a module-level window handle would be lost (1.4, 2.4). The `left` position puts the phone's right edge at the right edge of the Control_Room window (1.5). The port returns "blocked" when `window.open` returns `null`, and the caller shows the link notice (1.6, 1.7, 2.7).
- **Where it is called.** The submit handler of `StartDialog.tsx` calls the port as its first statement, before `await drill.start(...)`, and never closes the window if the start fails (1.1, 1.8, 1.9). The sidebar button sits under "Open virtual light" and shows the 5 s notice (2.1, 2.6). The Phone_Window calls `focus()` on load (1.3). No Socket event, timer or page load calls the port (1.8).

### Audio_Handler (`demo-harness/src/operator-audio.ts`)

- **Place and route.** The handler is a separate Lambda of `demo-harness/`, bundled as `operator-audio` in `demo-harness/esbuild.config.mjs`, with tests in `demo-harness/tests/`. The route is `GET /v0/web/operator-audio/{incidentId}/{tier}` on the Drill API, under the existing `core-cognito-jwt` authorizer. Reason: the audio is a demo prop, so deleting `demo-harness/` and `infra/demo/` removes it and leaves the core deployable. A separate Lambda keeps the read of the core incidents table out of `drill-api`. Nothing in `services/` serves audio.
- **Auth.** API Gateway rejects a caller who is not signed in with 401 and does not call the handler (9.4). The handler adds no claims check of its own.
- **Same words as the real call.** It reads the Incident item and the Current_Call `call_requested` event for the requested Tier, read only, and calls `buildScript` from `services/shared/operator-script.ts` with: level, summary and `occurredAt` from the Incident; Tier, on-call name and `call_requested` time from the event; elapsed seconds = `call_requested` time minus `occurredAt`, the rule of `services/notify-call/real-call.ts`. It reads no SSM roster and no phone number (9.1). It reads the Voice_Config from the same parameter as `drill-api`, parsed with `parseVoiceConfig`, and asks Polly for SSML speech as MP3.
- **Reply shape and status mapping** (follows `docs/briefs/p5-virtual-phone-infra.md`). The reply holds no phone number and no wait handle (9.1).

| Case | Status | Body |
| --- | --- | --- |
| Open Incident, Current_Call for that Tier | 200 | base64 MP3, `Content-Type: audio/mpeg`, `isBase64Encoded` true (9.1) |
| Unknown Incident | 404 | `{"error":"not_found"}` (9.2) |
| Closed Incident, or no Current_Call for that Tier | 409 | `{"error":"no_current_call"}` (9.3) |
| Not signed in | 401 | from API Gateway, handler not called (9.4) |
| Polly or Voice_Config failure | 502 | `{"error":"unavailable"}` |

- **The browser receives raw MP3 bytes.** The HTTP API decodes the base64 body because of `isBase64Encoded`, so the relay reads `arrayBuffer()` and does no decoding of its own; it owns the fetch with the session of the tab.
- **Cache by Incident and Tier in Lambda memory,** bounded to a small number of entries, so a second request does no new synthesis (9.5). The elapsed seconds are fixed by the `call_requested` event time and not by the request time. Reason: a replay or a second Control_Room tab must hear the same words as the first request.
- **It writes nothing.** No Timeline_Event, no incident change. Core code imports nothing from it.

### Ack handler (from virtual-phone)

`services/ack-api/handler.ts` today forces `web` on the route for signed-in users and ignores the body `channel`. The new rule is in `control-room-ui` 11.3, 11.12 and 11.13 and is not restated here (9.6). In short, the signed-in branch of the body parser accepts an absent `channel`, `web` or `phone`; any other value is a client error and writes no Timeline_Event, as `escalation-engine` 5.8. The IAM route used by the Contact_Flow is unchanged, and the `forced` log path of the signed-in route goes away.

### Visual check

A screenshot script in `web/virtual/phone/scripts/` drives the Phone_Window with fake messages posted on a `BroadcastChannel`, with no backend, for every state of `2c`, `2d` and `2e` plus Missed and the notice. Output goes to `web/virtual/phone/screenshots/`, with a README there that pairs each PNG with its light-phone wireframe (`2c`, `2d`, `2e`), laid out like `web/screenshots` (10.1 to 10.4). `scripts/` belongs to Claude Code and is not edited; the page's own folder keeps the check removable with `web/virtual/`.

## Data Models

No stored data, no new DynamoDB attribute, no contract change, no new Ack_Channel value and no new Timeline_Event type. The only models are the channel messages above, the optional `operatorAudioUrl` of the Drill_Config, and the Audio_Handler reply. The in-memory audio cache is lost with the Lambda environment and is never needed for correctness.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system. Properties bridge human-readable requirements and machine-verifiable guarantees.*

### Property 1: For all event sequences, the phone follows at most one Incident and ignores Call_Events of every other Incident until it is back in Waiting.

**Validates: Requirements 3.2, 3.3, 6.6**

### Property 2: For all event sequences, a Ringing phone leaves Ringing only by Decline or by `escalated`, `unacknowledged`, `acked` or `closed` for the followed Incident, never by a timer tick.

**Validates: Requirements 3.7, 3.8, 3.9**

### Property 3: For all event sequences, a Tier already rung for the followed Incident never rings again, and after `unacknowledged` no `call_requested` rings until `closed`.

**Validates: Requirements 6.2, 6.8, 6.9**

### Property 4: For all key and audio sequences, the phone sends at most one `ack-request` per call, and Replays_Left stays between 0 and 3.

**Validates: Requirements 4.3, 4.4, 4.5, 6.3**

### Property 5: For all key and audio sequences, the 8 s key wait is armed only after audio ends or fails, and never runs while audio plays.

**Validates: Requirements 4.8, 4.9, 11.1, 11.2, 11.5**

### Property 6: For all sequences, a key other than 1 or 9 leaves the state and the key wait unchanged.

**Validates: Requirements 4.7**

### Property 7: For all Ack_API answers, the relay result is one of `acked`, `already_acked`, `not_waiting` or `error`, and any answer outside the three known ones, a rejection or a timeout gives `error`.

**Validates: Requirements 5.6, 5.7, 8.6**

### Property 8: For all `ack-result` values and for `acked` Call_Events, the screen shows the matching line, with "You pressed 1." only when this phone sent key 1.

**Validates: Requirements 5.1, 5.2, 5.3, 5.5**

### Property 9: For all relay message and tick sequences, the offline notice is shown only while Waiting and is cleared by any relay message.

**Validates: Requirements 7.3, 7.4, 7.5, 7.8**

### Property 10: For all timelines, Current_Call is the latest `call_requested` with no later `acked`, `escalated`, `unacknowledged` or `closed`, or none, and a Waiting phone rings for it exactly when it is present.

**Validates: Requirements 12.1, 12.2, 12.3, 12.4**

### Property 11: For all event streams with duplicates and other types, the relay forwards only the five types, each once.

**Validates: Requirements 7.6**

### Property 12: For all received values, a value that does not match a pinned message shape is ignored with no reply, and each example file parses as its own `kind`.

**Validates: Requirements 8.7**

### Property 13: For all messages the relay or phone sends, no field holds a phone number, token, wait handle or summary, and an `ack-request` always leads to an Ack client call with `channel` `phone`.

**Validates: Requirements 8.5, 8.9**

### Property 14: For all Incident states, the Audio_Handler answers 200 (base64 `audio/mpeg`) only for an open Incident with a Current_Call for the requested Tier, otherwise 404 for unknown, 409 for closed or no Current_Call, and 502 for a Polly or Voice_Config failure; a 200 reply holds no phone number, and 401 comes from API Gateway with no handler call.

**Validates: Requirements 9.1, 9.2, 9.3, 9.4**

### Property 15: For all repeated requests for the same Incident and Tier, Polly is called once and the replies are equal, with the script built from the `call_requested` time, the Incident level and summary, elapsed seconds equal to the `call_requested` time minus `occurredAt`, and no SSM roster or phone number read.

**Validates: Requirements 9.1, 9.5**

### Property 16: For all body `channel` values on the signed-in Ack route, absent or `web` records `web`, `phone` records `phone`, and any other value is a client error that writes no Timeline_Event.

**Validates: Requirements 9.6**


## Error Handling

- **Popup blocked:** the port reports blocked; the notice has a link and the start request still goes out (1.6, 1.7, 2.7).
- **Start request fails:** the Phone_Window stays open (1.9).
- **Relay absent or late:** the notice of 7.3 or 7.4 in Waiting only; a call in progress is never disturbed (7.8).
- **Audio failure or silence:** "Audio could not play", keypad active, key wait armed (4.9, 11.4, 11.5).
- **Ack failure or silence:** "Could not acknowledge" with the Control_Room hint, then hang up; the relay never retries (5.3, 5.4, 8.6).
- **Unknown or malformed channel message:** dropped silently at both ends; stray messages from other tabs are expected (8.7).
- **Missing or invalid `operatorAudioUrl`:** Phone_Available is false; no button, no auto-open, no relay, and the drill start behaves as before (10.8).
- **Polly or Voice_Config failure in the Audio_Handler:** 502, no audio, and the phone shows "Audio could not play".

## Testing Strategy

PBT applies to the pure parts: the phone reducer, the message parser, Current_Call, the relay forwarding filter, the Ack result mapping, the audio status mapping and cache, and the Ack channel parse. Rendering, build config and window side effects use example tests.

- **Property tests (Vitest + fast-check, at least 100 runs, tag `Feature: virtual-phone, Property N`):** P1 to P16, one test each. Reducer tests use a fake clock; the Audio_Handler tests (in `demo-harness/tests/`) use a mock store and a mock Polly client.
- **Example tests:** window port (reuse, focus, blocked, `about:blank` check, first-statement order in `StartDialog.tsx`), fake `navigator.locks` for the single relay, the `operatorAudioUrl` parse, the Phone_Window with throwing stubs for `fetch`, `WebSocket` and storage (8.8), and the Ack button sending no `channel` (8.10).
- **Build checks:** `web/` builds with the page present, builds and passes tests with `web/virtual/` moved away, and the flag is off then (10.7, 10.9). Each app tests against its own copy of the example files.
- **Visual check:** the screenshot script above, compared with `2c`, `2d` and `2e`.
- **Manual:** the "Done when" list of the brief in Chrome and Firefox, including two Control_Room tabs and closing the Control_Room.
