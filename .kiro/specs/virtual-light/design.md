# Design Document

## Overview

The Virtual_Light is the beacon on screen. `control-room-ui` already computes the Display_State (`web/src/light/display-state.ts`) and sends it through `createLightSender` (`web/src/light/light-sender.ts`) over three ports in `web/src/light/ports.ts` (`LightChannelPort`, `LightWindowPort`, `LightComponent`). Today `web/src/app/production-deps.tsx` wires those ports to `interimLightPorts`, a never-throwing stand-in. This spec replaces that one wiring point with a real `LightChannelPort` (a `BroadcastChannel`) and a real `LightWindowPort` (`window.open` with reuse and focus), and keeps the inline dot as `web/`'s own static component. It also builds the Light_Window: an extra page of the `web/` build in `web/virtual/beacon/` that draws the Virtual_Light, plays the Light_Sound and receives the channel. Requirement IDs refer to `requirements.md` in this folder. Brief: `docs/briefs/p5-virtual-light.md` ("Where the code lives", "Infra"). Wireframes: `docs/images/light-phone-wireframes/2a.md`, `2b.md`. Ownership and the core/demo line: `.kiro/steering/structure.local.md`.

## Architecture

```mermaid
flowchart LR
  subgraph src [web/src - Control_Room, core]
    DS[display-state] --> LS[light-sender]
    LS -->|LightChannelPort| CH
    SH[Shell / DrillControl] -->|LightWindowPort.open| WIN
  end
  CH[(BroadcastChannel sirenus-light)]
  WIN[window.open Light_Url]
  subgraph virt [web/virtual/beacon - Light_Window, demo prop]
    REC[receiver] --> PAT[pattern fn]
    REC --> SND[sound fn]
    PAT --> DOME[dome, beam, level bar]
    SND --> AUDIO[AudioEngine]
  end
  CH --> REC
  REC -->|hello| CH
```

Folder layout inside `web/`:

- `web/src/` is the Control_Room. `web/src/light/` holds the display state, the sender, the two port implementations and the inline dot.
- `web/virtual/beacon/` holds `index.html`, `src/` and `tests/` of the Light_Window. `web/virtual/phone/` belongs to spec `virtual-phone` and is not touched here.

Decisions:

- **Extra page of the existing build, not a second app (10.1).** The Light_Window is a demo prop, so a top-level app would add a deploy script and a CI job for it. One Vite build, one `package.json` and one `node_modules` mean `scripts/deploy-web.sh` already uploads `dist/virtual/beacon/index.html` with the rest of `dist/`, and the existing `web/` CI job already builds and tests it. The Light_Url is the fixed path `/virtual/beacon/index.html`; the Web_App does not look it up (10.8).
- **Discovery at build time, not at run time (10.3, 10.4).** `web/vite.config.ts` adds the page to its `htmlInputs` only when `web/virtual/beacon/index.html` exists (`existsSync`) and sets the compile-time Light_Flag from the same check. Reason: one check feeds both the page list and the flag, so they cannot disagree, and no `/virtual.json`, fetch or deployment file is needed. The flag is read in one place in `web/src/light/` so the wiring and the tests have one switch.
- **One origin in every mode (6.5).** A single Vite dev server serves the Control_Room and the Light_Window, and production serves both from the same CloudFront origin, so `BroadcastChannel` works with no proxy. In fixture mode the `fixtureRoutes` middleware leaves paths containing a `.` alone, so `/virtual/beacon/index.html` is served as the real file.
- **No imports across the line, either way (10.2).** `web/src/` never imports `web/virtual/`, and `web/virtual/` never imports `web/src/`. They meet only through the channel name, the message shapes and the Light_Url. Reason: deleting `web/virtual/` must leave `web/` building and working (10.6), and the Light_Window must have no Control_Room code, session or Socket (6.4). A test enforces this (see Testing Strategy).
- **The channel is a browser `BroadcastChannel` named `sirenus-light`.** Reason: same-origin, same-browser delivery with no server and no infra (6.5), and it is the shape `LightChannelPort` already expects.
- **No infra, no Terraform (Introduction).** The page is a static file in the existing `web/dist/`; the security headers policy blocks neither popups, `BroadcastChannel` nor audio, so Claude Code has nothing to do for this spec.

## Components and Interfaces

### Light_Channel message shapes

No contract package covers browser-only, non-persisted messages, so the shapes are pinned here (owner decision) with example files in `.kiro/specs/virtual-light/examples/`. `web/` keeps its own copy of the examples under `web/tests/light/support/` and `web/virtual/beacon/` keeps another under `web/virtual/beacon/tests/support/`, each parsed by its own tests, so a shape change breaks both suites without any import between them.

| Name | Direction | Shape | Example file |
| --- | --- | --- | --- |
| `sirenus-light` | both | `BroadcastChannel` name | none |
| State_Message | Control_Room to Light_Window | `kind` "light-state", `state` one of `level`, `no-data`, `offline`, `level` 0 to 3 only when `state` is `level`, `sentAt` in ms | `examples/state-message.json` |
| Hello_Message | Light_Window to Control_Room | `kind` "hello" | `examples/hello-message.json` |

The messages carry no incident id, summary, name or token (6.1, 6.2). A message with a missing or unknown `kind`, or a `state` outside the three values, is ignored (6.3).

### `web/src/light/` (core side)

- **Light_Flag read.** One small module exposes whether the Light_Flag is on. Everything below that depends on the Light_Window goes through it, so flag off means one code path: the stand-in ports, no button, no auto-open (10.4, 10.5).
- **Channel port (new).** Wraps one `BroadcastChannel`. Sending posts a State_Message with `kind`, the `state`/`level` split and `sentAt`; the Hello filter passes only `kind` "hello". It holds no session object, so no token can reach the channel (6.2, 6.4). The sender keeps its existing 5 s heartbeat (5.2) and answers a Hello at once (5.4).
- **Window port (new).** `open` calls `window.open` with an empty address, the name `sirenus-light` and a features string that starts with `popup` and sets a small width and height, on every call and not only the first. Reason: a window first opened without the features becomes a tab, and navigating it later cannot make it a popup (3.2). The port then decides from the window itself, not from a remembered handle: only when its address is still `about:blank` does it navigate to the Light_Url; otherwise it only focuses it. Reason: a module-level handle is lost when the Control_Room reloads, and navigating then would reload a running Light_Window and reset its state and sound clock; the window's own address survives (3.3, 3.5, 7.6). Position is left to the browser (3.6). A `null` return is reported as blocked, not thrown (3.8).
- **Wiring in `production-deps.tsx`.** With the flag on, `lightPorts` is built from the real channel and window ports; with it off, the existing stand-ins are used and behave exactly as today (10.4, 10.5, 10.7). `Light` becomes a static inline dot in the beacon colours: no blink, no rotation, no sound, no `AudioContext` (2.7, 9.7, 11.6). The `InterimLight` component is renamed and kept in `web/src/light/` for Overview and Incident.
- **Button and notices.** The existing "Open virtual light" button (and its phone-layout variant) is hidden when the flag is off, instead of disabled with a hint (3.1, 10.4). The existing blocked-popup alert slot in `Shell.tsx` is reused, with no second notice: after a successful open it shows "The virtual light opened in its own window." for a few seconds (3.7), and the blocked text gets a link to the Light_Url (3.8). Both texts live in `web/src/text/ui-text.ts`.
- **Auto-open.** `Shell.tsx` `confirmDialog` (welcome confirm) and `DrillControl.tsx` `openDialog` ("Start drill" in the top bar) each call the window port as their first statement, before any `await` or state update. Reason: the browser counts a popup only inside the click, and one click opens at most one popup (7.1 to 7.3). The Start dialog submit is not touched; it belongs to the virtual phone (7.4). A failed drill start leaves the window open because nothing closes it (7.5). Nothing opens the window from a Socket event, a timer or a page load (7.7).

### `web/vite.config.ts`, `vitest.config.ts`, `tsconfig.json`

- **`vite.config.ts`:** the `existsSync` check described under Architecture, feeding `htmlInputs` and the Light_Flag. With the page absent, the build output has no `virtual/` folder and the flag is off (10.3, 10.6).
- **`vitest.config.ts`:** `include` adds `virtual/**/*.test.{ts,tsx}`; it defines the flag for tests, on by default, and `web/` tests that need the off case stub the single flag read (10.3, 10.4).
- **`tsconfig.json`:** `include` adds `virtual`, strict mode applies to both folders. `npm run build`, `npm test` and `npm run typecheck` in `web/` cover the Light_Window.

### `web/virtual/beacon/src/` (Light_Window)

- **Pattern function.** One pure function of (Display_State, ms since the state began) returning colour and intensity, with all six states' timings in one constants file, copied numerically from `beacon-firmware` design "Patterns" and Requirement 1. The caller (an animation-frame loop) supplies the elapsed time from a `stateStartedAt` timestamp. No random timing (2.2, 8.8).
- **State clock rule.** `stateStartedAt` is set only when the new Display_State differs from the applied one. A State_Message with the same Display_State, including the 5 s heartbeat, never touches it. Reason: a heartbeat that restarted the clock would restart the beeps every 5 s, and level 3 would never go silent after 60 s (1.8, 5.2, 8.3, 8.5).
- **Sound function.** A pure function that yields the finite list of beep start offsets for a state (level 2: 100 ms every 1000 ms for 30 s; level 3: 100 ms every 334 ms for 60 s), built from the same constants file as the pattern function so periods and limits cannot drift from the light. The red flash is drawn from the same elapsed time, so a beep and its flash share one time source (8.1 to 8.4).
- **AudioEngine.** One `AudioContext` and one 2700 Hz oscillator at a fixed volume (8.6). Beeps are scheduled once per state change on the `AudioContext` clock with gain steps, not gated per animation frame. Reason: browsers pause animation frames and throttle timers in a covered window, which is exactly the Light_Window right after the judge clicks Start, so a frame-driven gate would be silent when the alarm begins. On a state change or Mute the engine cancels the scheduled values and sets gain to zero (8.5, 9.5). On Unmute it schedules only the beeps still ahead of the current elapsed time, so sound resumes mid-pattern. A suspended context shows "Click to turn on sound"; the click resumes the context and schedules the remaining beeps (9.1, 9.2). Locked audio never delays the light (9.3). Mute is in-memory React state only, so a reload starts unmuted (9.6). Ack does not stop the sound; only the time limit or a state change does (8.7).
- **BeaconLight.** Draws the dome, beam and three-segment level bar from wireframes `2a` and `2b`. The beam rotates only at levels 2 and 3, on the pattern clock, so there is no second animation clock (11.1 to 11.3). The level bar is lit up to the level and fully off for no-data and offline (11.4, 11.5). The component opens no socket, makes no request, reads no storage or session, and plays no sound (2.3 to 2.6).
- **LightWindowPage.** Mounted by `web/virtual/beacon/index.html`, outside the Control_Room's sign-in guard and sharing none of its providers (4.6). Holds the Display_State, `stateStartedAt`, mute and audio-locked state. Shows the light filling the window, the label, the full-screen button and the controls (4.1, 4.2, 4.4). Sets the window title to "<label> — Sirenus light" (4.3), focuses itself once on load (3.4), uses a dark background in every theme (4.8) and shows no incident data (4.7).
- **Receiver.** Opens the channel, posts a Hello on start (5.3) and applies a State_Message only if its `sentAt` is newer than the applied one (5.8). Before the first accepted message the window shows no-data and no timer runs (4.5). The 15 s offline timer starts at the first accepted message and resets on every accepted one; when it elapses the window shows offline (5.6), and an offline report from the Control_Room shows offline at once (5.5). The next accepted message leaves offline, whatever its `sentAt` relative to the pre-offline state, because there is no live state left to compare against (5.7). Messages that fail the shape check are dropped before any of this (6.3).

### Visual check

`web/virtual/beacon/scripts/shots.mjs` drives the page with fake State_Messages posted on a `BroadcastChannel`, no backend, and captures the six states plus muted and audio-locked to `web/virtual/beacon/screenshots/`, with a README pairing each image with wireframe `2a` or `2b`, in the format of `web/screenshots/README.md`. Claude Code adds the page to `scripts/ui-shots.sh`.

## Data Models

No new stored data, no new DynamoDB attribute and no contract change. The only shapes are the two channel messages in the table above, which live in browser memory for the life of the tab or window (6.4). The Light_Flag is a compile-time boolean, not data.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Every state pair is distinct

For all pairs of distinct Display_States, the pattern function differs in colour or intensity-over-time, and no-data and offline never return the level 0 green.

**Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 2.1**

### Property 2: Level 3 flash cap

For all elapsed times in level 3, the pattern function has at most 3 rising edges in any one-second window.

**Validates: Requirements 1.5**

### Property 3: Sound follows the light's clock

For all Display_States and elapsed times, the sound function is silent outside levels 2 and 3, beeps only inside the 30 s and 60 s limits, uses the light's clock and restarts at zero on a state change.

**Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5, 8.8**

### Property 4: Channel shape filtering

For all values received on the channel, the receiver applies one only if it matches a State_Message or Hello shape exactly, and otherwise leaves the state unchanged.

**Validates: Requirements 6.3**

### Property 5: Newest message wins, silence means offline

For all orderings of State_Messages, the applied state is that of the greatest `sentAt`, and for all gaps of 15 s or more after the first accepted message the window shows offline until the next accepted one.

**Validates: Requirements 5.5, 5.6, 5.7, 5.8**

### Property 6: Heartbeats never restart the clock

For all sequences of same-state messages, including a 5 s heartbeat for 90 s, `stateStartedAt` is unchanged and level 3 sound is off after 60 s.

**Validates: Requirements 1.8, 5.2, 8.3, 8.5**

## Error Handling

- **Flag off (no `web/virtual/beacon/index.html` at build time):** the Web_App hides the button, opens no window on any click, uses the stand-in ports and works as before in every other respect, with no error and no network request (10.4, 10.5, 10.8).
- **`web/virtual/` deleted:** the Web_App still builds, passes its tests and runs, with the flag off and no `virtual/` folder in `dist/` (10.6).
- **Blocked popup:** `window.open` returning `null` is a result, not an exception. The port reports blocked and the notice shows the link; nothing retries and the Control_Room keeps working (3.8).
- **Existing window after a Control_Room reload:** its address is not `about:blank`, so the port only focuses it and the Light_Window keeps its state and clock (3.5, 7.6).
- **Locked or suspended audio:** a suspended context or rejected `resume` shows "Click to turn on sound"; the light keeps drawing (9.1, 9.3).
- **Malformed channel messages:** shape-checked before any field is read and dropped without an error, because a stray message from another page on the same origin is expected (6.3).
- **No message yet:** the window shows no-data from its initial state, not from catching an error (4.5).

## Testing Strategy

- **Property tests (Vitest and fast-check, at least 100 runs, tagged `Feature: virtual-light, Property N`):** P1 to P6 in `web/virtual/beacon/tests/`, with fake timers for P5 and P6. The Light_Window parses its own copy of the example files.
- **Unit tests:** the audio engine with a fake `AudioContext` that records scheduled gain times (once per state change, nothing per frame, cancel plus zero on state change and Mute, remaining beeps on Unmute, 2700 Hz, resume on click); both ports with fake `BroadcastChannel` and `window.open` (new blank window navigates, existing window focus only, blocked, popup features on every call, State_Message keys match `web/tests/light/support/state-message.json`).
- **Import boundary test:** scans the import lines of `web/src/` and `web/virtual/` and fails on any import across the line in either direction (10.2).
- **Flag tests:** with the flag on, the button shows and the two clicks open the window first in the handler; with it off, no button, no open, "Start drill" still works, and no `fetch` is made for the Light_Window (10.4, 10.5, 10.8).
- **Component tests (Testing Library):** `LightWindowPage` renders all six states with no backend and no session, the sound controls, and the inline dot creates no `AudioContext`.
- **Build checks:** `npm run build` with the page present gives `dist/virtual/beacon/index.html`; with `web/virtual/` moved away it still builds and tests pass, then the folder is restored (10.1, 10.6).
- **Visual and manual:** the screenshot run against `2a` and `2b`; the "Done when" checklist in the brief on a deployed build.

## Open questions

None.
