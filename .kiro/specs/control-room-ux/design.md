# Design Document

## Overview

A presentation change in `web/` only, in a light theme. Layout, order and UI text come from the owner's wireframes (`docs/images/wireframes/<id>.png` and `<id>.md`; ids in the brief "Map"); visual rules are in `.kiro/steering/ui.md`. Neither is copied here. The backend, contract, `config.json` keys, level rules and Data_Source methods stay as they are. The only data-layer changes are the three follow-ups of "Data Models". The spec starts after `control-room-wire-fix` is done: its mapper in `web/src/data/live/` (`wire.ts`) and golden replies in `services/tests/golden/` are inputs.

## Architecture

```text
Providers (Mantine light theme, Data_Source, light ports, live state, session)
  -> Shell: Top_Bar + <screen>
       desktop: Sidebar (Level 3: Rail)     phone: Tab_Bar + avatar menu
       Overview | Incident (or Empty_Incident_Screen) | Review
Fixture entry (dev only) -> same Providers, fixture Data_Source, built-in config
```

The decisions under "Components and Interfaces" follow this structure.

## Components and Interfaces

### Theme and components
- One Mantine theme file in `web/src/styles/`, light scheme forced, motion off, colors from the variables of `levels.css` only. Reason: a level change must recolor everything at once (`ui.md` "Theme"). The variable values change to a light palette; the variable names and the rule of one set per level stay (`control-room-ui` 16.1, 16.2).
- Level 3 sets a solid red status area with white text and a red page tint through variables; level 1 sets amber accent and tint. Reason: color is the only thing a level may change besides layout and the status line (5.3, 5.4).
- Mantine layout and data components; router `Link` through `NavLink` or `Anchor`. No raw `<a>`.

### Shell: Sidebar, Rail, Tab_Bar, Top_Bar
- One navigation model (three links, the Incident link with the open count) rendered by three presentations: Sidebar, Rail (Level 3, 768 px and wider) and Tab_Bar (under 768 px). Reason: one list of destinations means tab names and the badge cannot differ between them. The Rail shows icons with short visible labels (Overview, Incident, Review) and keeps the Light button and the avatar. Facts (System block, user name) hide there (5.1); navigation never does.
- Each screen renders its page title under the status row on phones (5.2). The width switch is a Mantine breakpoint at 768 px; the Level switch is `data-level` read by the shell. Reason: level 3 on a phone stays the Tab_Bar layout, since no Sidebar exists there (5.2).
- One user menu component opens from the Sidebar user row, the Rail avatar and the phone Top_Bar avatar. On a phone it also holds the "Shared demo" badge and "Open virtual light", since neither fits the Tab_Bar.
- The Session has no user name today (`web/src/auth/session.ts`). It gains one read-only accessor, `getDisplayName()`, that returns a string from the claims of the ID token that `oidc-client-ts` already holds in memory: `name`, else `email`, else "Signed in". Reason: screens never see a token (`control-room-ui` 18.3). This is a change to the session object and its tests, not to the Data_Source.
- The link chip text always accompanies its dot; Offline is neutral grey and never a level color (`ui.md` "Hierarchy").
- Light button: the Sidebar and phone menu show "Open virtual light", the Rail shows "Light". `LightWindowPort` gains a read-only `available` flag; the interim port sets it false and the button is disabled with its hint. When `virtual-light` ships its port sets it true and the shell needs no change. Reason: the port is the seam, and the flag is the smallest change that stops a silent button.

### Top_Bar and Status_Line
- The Status_Line content comes from one pure helper in `web/src/state/` that takes the live state (list loaded, latest open-list read failed, Socket state, open incidents) and returns one of: loading, unknown-level, offline, quiet, or an event. Its inputs are Data_Held (`listLoaded`), last read failed (`listError`), Socket state and the open incidents. Check order: no data held and read failed (2.6), loading (2.5), offline (2.8), read failed with nothing open (2.7), then quiet or event (2.2, 2.3). Reason: the quiet text must hold exactly when the light would be green and the last read succeeded, and one helper makes that testable without rendering. The offline text and the other fixed strings are single entries in `ui-text.ts`, shared with the header card of the Incident tab (8.5 to 8.7).
- Offline wins over an event: with the Socket down the data may be stale, so the bar says so while the cards keep their last data (wireframe 2i).
- A first-load failure (no data held, wireframe 2j) and a refresh failure (data held) are different states. First load: the bar reads "Level unknown until incidents load.", no Level tile, the Alert "Could not load incidents." with Retry (3.6). Refresh failure: tiles, cards, closed rows and the light keep the held data (`control-room-ui` 10.7, `ui.md` "States"), the same Alert shows above them (3.7), and the bar shows the latest event of the first-ranked incident, or the unknown-level text when nothing is open, never the quiet text (2.3, 2.7). The Alert lives in the screen region and appears once (`ui.md` "Each message appears once"); Retry calls the live state `refresh`.
- The event shown is the latest Timeline_Event of the first-ranked Open_Incident. The ranking (Level descending, none last, newest `occurredAt` first) is one function in `web/src/state/` shared by the Status_Line and the Incident tab (8.1, 8.2). On the Incident screen the line shows that incident's own latest event (2.4).
- "Updated {time}" comes from a timestamp that the live state sets on every successful read or push. Reason: the only honest sign that the link works while nothing happens.

### Routes and the Incident tab
- `parseRoute` gains one route kind for `/incidents` with no id; the id route stays. Reason: the link must open a screen when no incident exists, and a route kind keeps the choice testable without rendering.
- On `/incidents` the screen reads the same helper as the Status_Line, so the two cannot disagree. Its states replace only the header-card sentence: skeleton (8.5), error Alert with Retry (8.6), offline text (8.7), or "No open incident" with its sentence and button (8.4). The Timeline and context areas of the Empty_Incident_Screen stay in every state, with no Ack button and no context request (9.1, 9.2).
- With open incidents it replaces the URL (history replace, so Back does not loop) with `/incidents/:id` of the first-ranked one. The replace runs from an effect on the ranked list, so it also fires when an incident appears while the empty screen is shown (8.3). It runs only for the path `/incidents`, so a not-found id stays on its empty screen.
- An id that `getIncident` answers `not_found` shows the Empty_Incident_Screen with "Incident not found." (8.8). This replaces the load error of `control-room-ui-fix` 2.2 for that one error kind; other errors keep the retry alert.
- The Empty_Incident_Screen is the same screen component with an `incident` prop of none, so layout cannot drift from the real one. No context request starts because the request is keyed by incident id.

### Overview
- Two top regions by state: the quiet card (3.1) when the list is ok, the Socket is up and nothing is open, the three stat tiles (3.2) when something is open or the Socket is down ("Current level" reads "Offline"). At level 3 the tiles and "Recently closed" are not rendered and the card takes the full width with an "Open incident →" label (5.3). The label is part of the one card link, so there is no button inside a link.
- With no data held, a failed read shows no Level tile (wireframe 2j); with data held the tiles stay (3.6, 3.7).
- Countdown_Figure is one component used by the incident card and the Incident header card. It takes seconds remaining and the Tier, and picks its sentence from `ui-text.ts`. The value comes from the existing countdown helper (`control-room-ui` 13.4), so the clamp at zero stays in one place. The bar is a static `Progress`.
- Under 768 px both closed lists render as row cards (When, Summary, "MTTA {t} · MTTR {t}", "Channel: {channel}") from the same rows as the desktop table, through one `ClosedRow` component with a table and a card presentation (3.5, 10.3; wireframes 2r, 2s). Reason: one row model, so the two layouts cannot show different numbers.
- Recently closed uses `getReview({ limit: 5 })` alone, refetched when a `closed` Timeline_Event arrives. The review reply already carries `level` per incident (`toIncidentView` in `services/web-read/handler.ts`), so the mapper keeps it as an optional `level` of `ReviewItem` (web-owned type). A row without it shows "—". Reason: one read gives every column. Fallback if the mapper change is rejected: join the closed list the live state already holds (`CLOSED_LIST_LIMIT`), still with no new read.

### Incident screen
- Header card with Acknowledge and Countdown_Figure; button rules stay in `web/src/state/ack-rule.ts`. "Acknowledging…" shows while the request runs; the button still follows the timeline, not the reply (`control-room-ui` 11.11). The notices render as calm text under the button, and once acked the card shows "Acknowledged by …" with the muted line "No countdown once acknowledged." (6.4). The header card comes first in the one-column order (Level 3 and phones), so the button is above the fold at 390 px (5.5, 6.10). A component test checks DOM order only; the fold is checked in screenshots.
- Context: logs in `Code` with the group per line, first 20 rows, then "Show all ({n})" that reveals rows already fetched; CloudTrail as a `Table`. Each section has its own status badge and "Couldn't load." text, so one failing section never hides the other (7.1, 7.2). No logs section: CloudTrail takes the column (7.3). Other account: one muted line (7.4). The request starts once per incident id and again only on Refresh (`control-room-ui` 14.3).

### Review
- Stat tiles and a table with sticky header and right-aligned numbers; under 768 px row cards with no Escalations, Tier or Drill (10.3). The Drill column and Autopsy slot render empty. "—" for a missing average, "No closed incidents yet." when empty. Durations use the shared formatter.

### Formats, states and text
- One module `web/src/format/` holds time and duration formatting; a `Region` wrapper gives each data region the four states. Reason: the same states and formats everywhere, kept in one place. Tabular figures are a CSS rule.
- All strings move to English in `ui-text.ts`; a test scans it for Vietnamese diacritics. `virtual-light` `requirements.md` section 2 gets English labels in the same change; that spec has no design yet.

### Fixture mode
- The fixture entry is a second HTML file and a Vite mode `fixture` (port 5174, script `dev:fixture`). That HTML is a rollup input only in mode `fixture`; the production build config has `index.html` as its only input. The fixture code is reached only behind a build-time constant, so a production build neither emits the fixture page nor bundles its code. A test builds and greps `dist/` for a marker string.
- `?scenario=` is read once and picks incidents, timelines, context, review, connection state and error kind for the existing fixture Data_Source (`web/src/data/fixture/`). Scenarios are those of the brief "Map" plus `refresh-error`, which the Map lacks because its `load-error` is the first-load failure (2j). `refresh-error` serves the `level2-waiting` data, then makes the next open-list read fail (Retry or a reconnect refetch), so the held tiles and cards, the Alert above them and the status line of 3.7 and 2.3 can be checked; its reference is wireframe 2b with the Alert of 2j above the tiles. Unknown names use `quiet`. First paint of any Scenario shows the loading state of 2.5.
- `live` drives the fixture source with `emit` on fixed `setTimeout` delays (open, light 2, call tier 1, escalate, call tier 2, ack, close). No random part.
- Fixture data is built from the golden replies through the mapper in `web/src/data/live/`, so a wire change breaks the fixture tests first. The stub session returns "demo" from `getDisplayName()` and its `signOut` shows a notice, so the user menu stays.

## Data Models

No new stored data and no contract change. Type and mapper changes in `web/src/data/` only:

- W1: `ContextReply` log lines gain `group: string` in `web/src/data/data-source.ts`; the mapper keeps it.
- W2: Logs Insights `@timestamp` ("2026-11-20 10:02:00.000") is UTC without a zone. The mapper turns it into ISO UTC before any screen sees it, so logs and CloudTrail agree. The test sets a non-UTC `TZ` (for example `Asia/Ho_Chi_Minh`).
- W3: the golden `web-read-incident.json` gains `name` and `role` on the `acked` event, as the engine writes them (`services/engine/timeline.ts`). This edits a test fixture under `services/tests/golden/` at the brief's request; no handler code changes.
- `ReviewItem` gains optional `level`. These are type and mapper changes in `web/src/data/`; the Data_Source interface keeps its methods.

## Error Handling

- A failed open-list read keeps the held data and shows one Alert with Retry (3.6, 3.7); the status text per 2.6, 2.7.
- A failed context section shows its own badge and "Couldn't load." and never hides the other section (7.1, 7.2).
- An unknown incident id shows "Incident not found." and no load error (8.8). A throwing screen keeps the shell (`control-room-ui-fix` error boundary).
- The Socket down shows the offline text and keeps the data (2.8); reconnect uses fixed delays (`control-room-ui` 10.4).

## Correctness Properties

- P1: at every Level and width, a navigation with Overview, Incident and Incident review is present (1.1, 5.1, 5.2)
- P2: the status text is a function of (Data_Held, last read failed, Socket state, open incidents): quiet only when Data_Held holds, the last read succeeded, the Socket is connected and nothing is open; no data held and read failed gives the unknown-level text; not loaded gives "Loading…"; Data_Held and Socket down gives the offline text; Data_Held, read failed and nothing open gives the unknown-level text, never quiet; with an open incident and the Socket up, the latest event of the first-ranked incident whether the last read failed or not, on the Overview, the Review screen and the Empty_Incident_Screen (2.2 to 2.8)
- P3: the Countdown_Figure never shows a negative value and shows "Waiting for escalation" at zero (4.4)
- P4: an acked incident shows no countdown and no Ack button on the Overview (4.5, 4.6)
- P5: ranking puts higher Level first, no-Level last, newest `occurredAt` first on ties; `/incidents` opens the first-ranked Open_Incident, also when one appears while the empty screen is shown; with none, the header card shows the skeleton, the alert, the offline text or "No open incident" by the P2 condition; the empty screen has no Ack button and makes no context request (8.1 to 8.7, 9.1, 9.2)
- P6: an unknown id shows "Incident not found." and no load error (8.8)
- P7: every duration renders through one formatter and never as `Xm Ys` (11.1)
- P8: no Vietnamese diacritic remains in `ui-text.ts` (11.2)
- P9: the light button is disabled with its hint whenever the port is unavailable (1.5)
- P10: the production bundle holds no fixture marker and the production build has one HTML input (12.5)
- P11: a log line and a CloudTrail event of one UTC instant show the same time under any `TZ` (6.8)

## Testing Strategy

- Component tests with the fixture Data_Source, selecting by `data-testid`, per requirement group in tasks.md; existing tests change only where a requirement forces it.
- Property tests (fast-check, already in `web/tests/`) for P2, P3, P5, P7 and P11. The mapper test for P11 runs under `TZ=Asia/Ho_Chi_Minh`.
- One build test for P10, one text test for P8. Ack above the fold is tested as DOM order only.
- The visual check of `ui.md`: screenshots of every screen and Scenario of the brief "Map" at 1440×900 and 390×844 in `web/screenshots/`, compared with the wireframe PNGs, with the brief's corrections applied (level 1 has no wireframe; sample data is not a rule). This is a review step, not a test suite.
- Deployed run by the owner: sign in on laptop and phone, drill, ack on the phone, sign out (brief "Done when" 5).

## Decisions closed

- Fixture_Mode keeps the user menu; its stub `signOut` shows a notice.
- `control-room-ui` 17 is unchanged. After a failed refresh the light, tiles and cards keep the data held and pushed; the region Alert carries the error, and the Top_Bar keeps the latest event, or says the level is unknown when nothing is open.
