# Implementation Plan

## Overview

Start after `control-room-wire-fix` is done (mapper in `web/src/data/live/`, golden replies in `services/tests/golden/`). All paths are under `web/` unless stated. Design sections are cited by name. After each UI task, run the visual check of `.kiro/steering/ui.md` against the wireframe ids of the brief "Map".

## Tasks

- [x] 1. Add the formatter, the `Region` wrapper and English text
  - `src/format/` for times and durations (replace the two duration formats); `Region` with Skeleton, empty, error (with Retry) and data states; all strings in `src/text/ui-text.ts` in English, including the status templates, the offline and level-unknown texts. Design "Formats, states and text".
  - Tests: formatter cases, property test for P7, diacritics scan for P8.
  - _Requirements: 11.1, 11.2_

- [x] 2. Add the light theme and the level variables
  - Theme file in `src/styles/` (light scheme forced); new light values in `levels.css` for levels 0 to 3, amber for level 1, solid red status area and red page tint for level 3. Design "Theme and components".
  - _Requirements: 5.3, 5.4_

- [x] 3. Apply the data-layer follow-ups (depends on `control-room-wire-fix`: its mapper and golden replies)
  - Add `group` to the `ContextReply` log line and map it; convert Logs Insights timestamps to ISO UTC in the mapper; keep the per-incident `level` as optional `level` of `ReviewItem`; add `name` and `role` to the `acked` event of `services/tests/golden/web-read-incident.json`. Design "Data layer".
  - Tests: mapper cases for `group`, `level` and the timestamp under `TZ=Asia/Ho_Chi_Minh` (P11); the Incident timeline test no longer renders "{name} ({role})".
  - _Requirements: 3.4, 6.6, 6.8_

- [x] 4. Add the fixture mode (depends on `control-room-wire-fix`)
  - `dev:fixture` script, fixture HTML as a rollup input only in mode `fixture`, Scenario table of the brief "Map" plus `refresh-error`, `live` Scenario, stub session. Build fixture data from `services/tests/golden/` through the mapper. Design "Fixture mode". Do this before the screen tasks so they can be checked.
  - Tests: every Scenario renders, including `refresh-error` (held tiles and cards, Alert above them after the failed read); unknown name falls back to `quiet`; production build has no fixture marker and one HTML input (P10).
  - _Requirements: 12.1, 12.2, 12.3, 12.4, 12.5_

- [x] 5. Add the `available` flag to the light-window port
  - Interim port sets it false. Design "Shell", light button.
  - Test: `tests/light/interim-ports.test.tsx` extended (P9).
  - _Requirements: 1.5, 1.6_

- [x] 6. Build the shell: Sidebar, Rail, Tab_Bar, Top_Bar, user menu
  - One navigation model in three presentations, link chip, light button with hint and blocked-popup notice, user menu with Sign out from the Sidebar row, the Rail avatar and the phone avatar (with the "Shared demo" badge and "Open virtual light" on phones). Add read-only `getDisplayName()` to the Session in `src/auth/session.ts` and to the fixture stub. Design "Shell: Sidebar, Rail, Tab_Bar, Top_Bar".
  - Tests: P1 at each Level and width, page title under the status row under 768 px, Incident badge count, chip in each Socket state, `signOut` called, `getDisplayName()` fallbacks in `tests/auth/session.test.ts`, Rail hides System block and name, phone menu content.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 5.1, 5.2_

- [x] 7. Build the Top_Bar status line and the ranking helper
  - One pure helper in `src/state/` (loading, unknown-level, offline, quiet, event; inputs Data_Held, last read failed, Socket state, open incidents) and one shared ranking function; timestamp for "Updated {time}" set by the live state. Design "Top_Bar and Status_Line".
  - Tests: property tests for P2 and the ranking part of P5, including first-load failure, refresh failure with an open incident (event shown) and refresh failure with nothing open (unknown-level text, never quiet); every screen shows the Top_Bar.
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 8.2_

- [x] 8. Rebuild the Overview and the incident cards
  - Quiet card, stat tiles, load-error alert, cards as one link, Countdown_Figure component, acked card, Level 3 card without tiles and "Recently closed", closed table (row cards under 768 px) from `getReview({ limit: 5 })` with refetch on `closed`. Design "Overview".
  - Tests: quiet state with no repeated message, tiles, countdown at tier 1, tier 2 and zero (P3), acked card with the muted line (P4), closed row with and without `level`, closed row cards under 768 px, first-load failure (no tile, one Alert), refresh failure (held tiles and cards kept, Alert above), Level 3 layout. Visual check includes `refresh-error` against wireframe 2b with the 2j Alert above the tiles.
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 5.3_

- [x] 9. Rebuild the Incident screen and its context states
  - Breadcrumb, header card with Acknowledge, "Acknowledging…", notices under the button, Timeline, log lines with group and "Show all ({n})", CloudTrail table, section badges, "Couldn't load.", no-logs and other-account states, Refresh with fetch time, `details`, one-column order. Design "Incident screen".
  - Tests: each context status, no logs section, other account, a log line and a CloudTrail event at the same time under a non-UTC `TZ`, `details`, the three notices, the acked line with "No countdown once acknowledged.", Ack before Timeline and context in DOM order (the fold is checked in screenshots).
  - _Requirements: 5.5, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.10, 7.1, 7.2, 7.3, 7.4_

- [x] 10. Add the `/incidents` route and the Empty_Incident_Screen
  - New route kind in `src/app/routes.ts`; redirect to the first-ranked incident, also when one appears; header-card skeleton, error and offline states; not-found handling; empty layout from the screen of task 9 with no incident. Design "Routes and the Incident tab".
  - Tests: P5, P6, `routes.test.ts` and `routes.property.test.ts` adjusted; no Ack button and no context request in any empty state; the inline light shows the Display_State.
  - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 8.8, 9.1, 9.2, 9.3_

- [x] 11. Rebuild the Review screen and update `virtual-light`
  - Tiles, sticky table (row cards under 768 px), "no ack", empty Drill column and Autopsy slot, empty state. Update `.kiro/specs/virtual-light/requirements.md` section 2 with English labels ("Level 2", "Offline", "No data").
  - Tests: averages and "—", "no ack" rows, empty state, row cards under 768 px without Escalations, Tier and Drill; row select opens the Incident screen.
  - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6_

- [x] 12. Update the shared-demo dialog
  - Title "Shared demo", text from the brief, button "Got it", once per session.
  - Tests: dialog text and "Got it".
  - _Requirements: 11.3_

- [-] 13. Final check
  - `npm run build`, `npm test`, `npm run typecheck`. Screenshots of every screen and Scenario of the brief "Map" at 1440×900 and 390×844 in `screenshots/`, compared with the wireframe PNGs, including the Ack above the fold at 390 px.
  - _Requirements: 5.5, 12.5_

## Notes

None.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1", "2", "3", "5"] },
    { "id": 1, "tasks": ["4", "6", "7"] },
    { "id": 2, "tasks": ["8", "9", "11", "12"] },
    { "id": 3, "tasks": ["10"] },
    { "id": 4, "tasks": ["13"] }
  ]
}
```
