# Design Document

## Overview

A `web/`-only change. When a drill exists the Control_Room gains a Drill_Control in the Top_Bar, a Start_Dialog, a Running_Popover, a Result_Popover and one notification. It also changes the layout of the Incident screen for every incident (requirement 17). Everything else (screens, incident Data_Source methods, `config.json`, levels) stays as it is (8.1, 8.3). Layout follows wireframes `3a`–`3p` and the sketches of `docs/briefs/m8-drill-fix.md` part 3; visual rules are in `.kiro/steering/ui.md`. Wire shapes come from `drill-engine` 5.2, 7.3, 8.1 and its golden files in `demo-harness/tests/golden/`; they are not copied here.

The drill knows nothing about incidents. A drill breaks the demo app, the core opens a real incident, and the existing screens show it. The only place the web relates a Run to an incident is the step list of the Running_Popover and the chip label, which read the incident store and write nothing to it (8.2 to 8.5, 16).

## Architecture

```text
config.json loaded
  -> drill discovery (/drill.json, once)   off: nothing below exists, no request
  -> DrillState provider (inside the live state provider)
       status reader  <- timer (5 s / 30 s), tab visible, Socket opened|closed, after start/end
       scenario cache <- first Run seen, or first Start_Dialog open
       transition record <- applied reads (fault-on notice, failed-result popover)
                         <- step-state changes after the shared baseline (step-2 popover)
       step state <- Run + incident store (pure derivation)
  -> Top_Bar: Drill_Control -> Start_Dialog | Running_Popover | Result_Popover
  -> notification (Mantine core Notification, drill-owned, fixed position)
DrillSource (live: fetch + session token | fixture: scripted)
```

Decisions:

- **A separate `DrillSource`, not new methods on `DataSource`.** The brief keeps the incident interface unchanged, and a plain deployment must not need drill code to satisfy a type. The live implementation sits in `web/src/data/live/` next to the incident source and reuses its token and request handling (9.4, 9.5). The fixture implementation sits in `web/src/data/fixture/` and is imported only by the fixture entry, so the production build holds no fixture code (11.5).
- **Discovery is one fetch of `/drill.json`, outside `config.json`.** A missing file must not be a config error, and CloudFront answers a missing file with the SPA page and status 200, so the parse (JSON object, https `drillApiUrl`) decides, not the status (1.2, 1.3). The reply is read without a token because the file is public static content. It runs once per page load with no retry (1.1).
- **Pending, failed and absent are all Drill_Off.** One flag is true only after a valid reply; everything drill-related renders from it, so no screen needs a loading branch for discovery (1.4, 1.5). The DrillSource is created only when the flag turns on, so no request can happen while off (1.6).
- **`callMode` is read at discovery and kept.** An unknown value turns the drill on and selects the "may call" notice instead of disabling the drill (1.7).
- **One Socket.** The drill state subscribes to the `DataSource` event stream the live state already uses and reacts only to `opened` and `closed`. Reason: `closed` coincides with the Page_Alarm returning to OK, which is when the Run goes `done`, and the poll alone would lag by up to 30 s (2.7, 2.8).

## Components and Interfaces

New files, all under `web/src/` (names are the plan; tests mirror them in `web/tests/`):

- `data/drill-source.ts`: the `DrillSource` interface, the Run, Drill_Scenario and result types, and the React context and hook.
- `data/live/drill-config.ts`: the `/drill.json` fetch and parse.
- `data/live/drill-wire.ts`: one guard and one mapper per route, and the error-code mapping.
- `data/live/drill-source.ts`: the live `DrillSource` on the Drill_API.
- `data/fixture/drill-fixture.ts`: the fixture `DrillSource` and the drill Scenarios.
- `state/drill-cadence.ts`: pure helpers for the poll interval, chip label, phase rows, step state and result-chip rule.
- `app/drill-state.tsx`: the provider with discovery, latest Run, scenario cache, read timer and transition record.
- `app/DrillControl.tsx`, `StartDialog.tsx`, `RunningPopover.tsx`, `ResultPopover.tsx`, `DrillNotice.tsx`: presentation only.

All drill text is added to `web/src/text/ui-text.ts` as one entry per string (`ui.md` "Text"): the texts of requirements 3 to 7, 10, 14, 16 and 19, with the new Phase name "Starting" and the notification texts. The call notices are a mapping from `callMode` to a text key, with unknown as the default case (4.5, 1.7).

### Wire layer

- **One guard and one mapper per route** (scenarios, latest runs, start, end), written by hand, as in `control-room-wire-fix`. The guard checks the shape of `drill-engine` 7.3 and 8.1; a reply that fails it, or whose JSON is not parsable, is a `server` error and never a throw (9.1, 9.2). Unknown extra fields are ignored so a backend that adds a field does not break the screen.
- **`failure` is decoded leniently.** It is optional; the three known codes are kept and any other string or wrong type becomes absent. Reason: the field only selects a text, so a backend that adds a code must degrade to the generic failed text and never blank the drill controls (18.1 to 18.3).
- **Errors map by `code` only.** The body `code` is looked up in the closed set `busy`, `alarm_active`, `daily_limit`, `unknown_scenario`, `not_found`; a missing or unknown code is `server`, and so is a 403 and a network failure (9.3, 9.6, 9.7, 5.7).
- **A 401 asks the session for one renewal and retries the request once** (`control-room-ui` 1.3, 9.4, 9.8). If renewal fails, the session shows its sign-in notice (`control-room-ui` 1.7) and the result is `unauthorized`; the drill leaves its state as it was and a start or end re-enables its button with no drill alert. If the retry is still 401, the result is `server`. A 403 never triggers renewal.
- **Run mapping:** phase start times, `endRequested`, `endReason`, `failure` and `latestFaultEnd` become optional fields of one web-owned Run type. The golden replies send `null` for `endReason` and `endRequested`, so the guard accepts `null` or a string for both and the mapper turns `null` into an absent field (9.1). The list route returns Runs and the web uses the first one, which is the active Run when one exists (`drill-engine` 7.4).

### Drill state and refresh

- **Cadence is a pure function** of "an Active_Run exists" and "tab hidden": 5 s, 30 s, or none (2.2 to 2.4). One timer is re-armed after each read, never an overlapping interval, so a slow reply cannot stack reads. A change to visible reads at once (2.5).
- **A successful start or end reply is applied at once** as the latest Run with a new sequence number, so older in-flight reads are dropped. Reason: without it the control would show Start drill, or End fault would re-enable, for one round trip, or up to 30 s if the follow-up read fails (2.6, 7.8, 3.2).
- **Immediate reads** run after that apply and on `opened` or `closed` from the Socket (2.6, 2.7). An immediate read requested while one is in flight marks "read again after it" instead of starting a parallel request.
- **A reply is applied only if it answers the newest request made.** Each read takes a sequence number; a late older reply is dropped, so a slow 30 s read cannot overwrite the read made after End fault.
- **A failed read keeps the last Run** and records the last good read time and a stale flag; a successful read clears both (10.5, 10.6). Retry is one immediate read (10.7). Start drill stays available while stale, since `busy` protects the backend (10.8).
- **The first read** happens once when the drill turns on, then the timer starts (2.1). Until it finishes, the Drill_Control shows Start drill (3.2).
- **Only the latest Run is kept.** With `limit=1`, no Active_Run means the first reply item is the newest finished Run, which is the Last_Run of 4.7 and the Run of the Result_Chip. A second request is not needed.

### Drill_Control

- **Control state is derived from the latest Run, the browser clock, the dismissal record and the step state.** An Active_Run gives the running chip with a static dot (3.3, 3.4, 3.8). A `done` Run younger than 10 minutes and not dismissed gives the Result_Chip (15.1). Anything else, or no first read, gives Start drill (3.2). While running there is no way to open the Start_Dialog (3.7).
- **The chip age and the time in phase use a 1 s clock owned by the DrillControl.** It runs only while an Active_Run exists or the Result_Chip shows, and stops otherwise. Reason: the Result_Chip must expire at 10 minutes without a status read (15.1, 15.2), and no timer should run when nothing is shown. The time is clamped at 0 so skew between browser and backend never shows a negative value (`ui.md`). It shows for "Starting", "Waiting for alarm" and "Recovering" only (3.9). The age uses the browser clock, as the brief states, against the `done` start time of the Run.
- **The `injecting` label comes from the step state while `endRequested` is empty:** "Waiting for alarm", "Acknowledge" or "Next: End fault"; the last also selects the filled variant (16.6, 16.7, 3.5). When `endRequested` is set the label is "Ending fault" with no time, in the default (light) variant, and "Drill · Ending fault" below 768 px (16.10). Reason: otherwise the chip would say "Next: End fault" in the filled variant while the popover shows "Ending the fault…".
- **Placement:** the Top_Bar gets one slot right after the link chip, filled only when the drill is on, outside the level-dependent parts, so it shows at every Level and screen (3.1). Under 768 px it uses the short texts, and the dialog and popovers take the full width (3.6, 19.1).

### Step state and Drill_Incident

- **The Drill_Incident is read from the live incident store (`useLiveState`), not from the Run and not from a contract field.** It is the newest open incident whose `occurredAt` is not earlier than the `warming` start time of the Active_Run. Reason: the contract has no drill field (`product.md`: don't invent fields) and the drill must not touch the core. A time bound is enough because only one drill can run (`busy`), and an older incident must never count, since the failed run of the brief left an unrelated incident open (16.2, glossary).
- **The step state is one pure function** of the Run and the incident list: step 1 done when a Drill_Incident exists; step 2 done when it has an ack event, with channel and time; step 3 never done while `injecting`. Output: the current step and the done times. Reason: the chip label, the Step_List and the auto-open all read it, so they cannot disagree (16.1 to 16.4, 16.6).
- **The incident store is read only.** No component of the Overview, Incident or Review screens receives a drill prop (8.3, 8.5).

### Transition record, auto-open and notification

- **"Once per run id" is a per-run-id record of what has fired**, kept in memory in the DrillState provider with one entry per run id and per kind: fault-on notice, step-2 popover, failed-result popover. Reason: the three triggers need the same guard. A page reload cannot repeat them, because they fire only on a change seen between two reads in this tab.
- **No trigger fires on the first state seen after a page load** (14.3, 16.9). The notice and the failed-result popover use transitions between two applied drill reads in this tab: not `injecting` to `injecting` (notice, 14.1); active to `done` with End_Reason `failed` (open Result_Popover, 15.6). The first applied read is their baseline. A Run first applied from a start reply counts as a transition, because the previous state in this tab was no Run.
- **The step-2 popover is evaluated on changes of the step state, not only on applied reads** (16.8). Reason: an ack can arrive by Socket `acked`, which triggers no drill read, so a read-based rule would miss it. The step state changes when the Run or the incident store changes, so the rule watches both.
- **The step-2 baseline is taken once both the first drill read and the first load of the incident store have finished** (16.9). Reason: the first drill read may apply before the store has loaded, so the state then would be "no Drill_Incident" and an already acknowledged incident would look like a fresh transition. An ack present at the baseline never opens the popover, whichever of the two finished first. Only a step-2 change after the baseline (step 2 not done to done while `injecting`, 16.8) opens the Running_Popover.
- **The baseline is shared with the other triggers in one way:** the first applied drill read is also the baseline of the notice and of the failed-result popover, so no trigger reacts to the state first seen after a load. The step-2 rule waits longer, for the store as well. The popover triggers also require a visible tab and no open Start_Dialog.
- **The notification is owned by the drill control** (`DrillNotice.tsx`), drawn with the `Notification` component of `@mantine/core` in the indigo accent, at a fixed position top right under the Top_Bar, with transition duration 0 and no auto-close and a close button; it spans the full width under 768 px (14.5 to 14.8). It adds no package, provider or CSS import (`@mantine/notifications` is not a dependency of `web/`). It is rendered by the Shell slot next to the Drill_Control and never inside a screen, so no screen contains drill text (8.5). It closes on the Socket `opened` event or when the Run leaves `injecting` (14.4).
- **The popovers have separate open state from the dialog.** The Running_Popover closes itself when the Run becomes `done`, and the Result_Popover opens only as 15.6 says (13.3, 13.4). The Start_Dialog stays open when a read finds an Active_Run; the next start then fails with `busy` (13.5).
- **Dismissal of the Result_Popover is kept in `sessionStorage`, keyed by run id.** Reason: 15.2 says it lasts for the tab session, so a reload must not bring the chip back, and the Shell already keeps its demo-dialog flag the same way. It holds only run ids, never a token or user data (see Data Models).

### Popovers and dialog

- **Start flow:** one request in flight; the button changes to "Starting…" and disabled, nothing else changes (5.2). On acceptance the dialog closes, the returned Run is applied and the provider reads at once (5.3, 2.6). A refusal keeps the dialog open with the text of its code; a new attempt replaces the alert (5.4 to 5.8). Start drill in the Result_Popover opens the dialog and closes the popover (15.5).
- **Phase rows are derived, not stored.** Three Phases in drill order; past ones "✓" with start time, the current one "●", later ones "–"; a past Phase without a start time shows "Skipped" (6.2, 13.1). The Result_Popover reuses the rows and adds the last "Ended · {label}" row (15.4). "Ends by" uses `latestFaultEnd` (6.3).
- **The Running_Popover body is chosen by Phase and `endRequested`:** the starting text in `warming`, the Step_List in `injecting` with `endRequested` empty, the static "Ending the fault…" line when it is set, the recovering text in `recovering` (6.4 to 6.6, 7.8, 16.1). End fault shows exactly while `warming` or `injecting` with no `endRequested`, so a reload or second device shows the same state; only "Ending…" is local (7.1 to 7.5). Ending before step 2 hides the Step_List afterwards (16.5).
- **The Result_Popover text is chosen by End_Reason and, for `failed`, by `failure`:** `fault_start_denied` has its own red text, every other value or none the generic red text (19.3 to 19.7). The title link and ✕ follow 15.3.
- **Demo user line** uses the `isDemoUser` value the Shell already holds (4.6).

### Incident screen layout

- **A CSS and component-order change** in `IncidentScreen.tsx` and `shell.css`, not drill code: Details (raw) is rendered right after the header card, open by default, with wrapping and a vertical scroll cap; the error log box, the CloudTrail table and the phone list get maximum heights; the table header is sticky (17.1 to 17.5). Reason: the alarm name sits in `details`, and the long lists made the page about two screens long in the first live drill.
- **Scroll boxes are focusable and named** by their section title so keyboard users can scroll them (17.6). The layout is the same for every incident and contains no drill text (17.7). "Show all" fills the same box, which does not grow (17.4). The whole screen fits in 2 viewport heights in `incident-long-context` (12.6).

## Data Models

Stored data: only the dismissal record, a small set of run ids in `sessionStorage` for the tab session (15.2). In memory only: the discovery result (on/off and `callMode`), the latest Run, the scenario cache with its load state, the last good read time, the stale flag and the transition record. The Run, Drill_Scenario and error-code types are web-owned and mapped from the golden replies; their field lists live in `data/drill-source.ts` and are not repeated here.

## Fixture mode

- **Scenarios** are added to the existing list in `data/fixture/scenarios.ts`: the names of 11.1, 11.2 and 11.6 to 11.14. Each sets the discovery result, the Run (or none), the scenario list state, the incident list and the scripted start and end results. The data is shaped like the mapped golden replies (11.4); a test builds every fixture Run through the wire mapper, so a shape drift fails a test.
- **Drill incidents come from the fixture incident list.** `fault-unacked` and `fault-acked` place an incident whose `occurredAt` is after the Run's `warming` start, with no ack event or a phone ack event; `fault-waiting` has none. `ended-failed-denied` places an unrelated open incident, so the check of 11.11 runs against a real incident card. `ended-old` and `ended-ok` set the `done` time relative to a fixed fixture clock, not the real clock, so the 10-minute rule is repeatable.
- **Open on load, already in final state.** `scripts/ui-shots.sh` only loads `?scenario=` and never clicks (12.1, 12.2), so the Scenario sets the opened surface. The `drill-dialog-*`, `drill-start-*` and `drill-daily-limit` Scenarios open the Start_Dialog, with the refusal alert shown without a click. `drill-warming`, `drill-injecting`, `drill-recovering`, `drill-ending`, `drill-end-error`, `drill-status-stale` and `fault-acked` open the Running_Popover; `ended-failed-denied` opens the Result_Popover. `fault-waiting` also shows the notification, so its transition record is pre-filled as if the transition had been seen. Only the fixture entry does this; the live Web_App never opens a surface on load.
- **`live-drill` is its own Scenario** (the drill variant of `live`, 11.3), not a query flag, so it can be filtered in `ui-shots.sh`. It plays on fixed delays through Start, starting, fault on, the incident opening, ack, End fault, recovering, closed and the Result_Chip "Fault ended", emitting the existing `opened`, `acked` and `closed` events through the same stream the live state uses, so the real path "Socket event triggers a read" is exercised.
- **Every other Scenario** has no discovery result and behaves as Drill_Off, so existing screenshots do not change. `incident-long-context` is a plain incident Scenario.
- **Screenshots** come from `scripts/ui-shots.sh` for every drill Scenario and those of 11.6 to 11.14, at both widths, compared with `3a`–`3p` and the brief sketches (12.1, 12.2). The Scenario-to-wireframe map in `scripts/` belongs to Claude Code, so it is outside this spec and no task edits it.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

- P1: for any text, parsing it as Drill_Config gives on exactly when it is a JSON object with an https `drillApiUrl`, and never throws (1.2, 1.3)
- P2: for any `callMode` value, the call notice is the one for `real` or `stub`, else the unknown text (1.7, 4.5)
- P3: for any combination of Active_Run and tab visibility, the poll interval is 5 s, 30 s or none as stated (2.2, 2.3, 2.4)
- P4: for any Run, scenario list and width, the control label has the title only when the scenario is found, the phase name for every Active_Run, and "Ending fault" with no time and the default variant whenever `endRequested` is set in `injecting` (3.3, 3.4, 3.5, 3.6, 16.10)
- P5: for any Run, the phase rows list the three phases in order, mark exactly the current one, show "Skipped" for past phases without a start time and "–" for later ones (6.2, 13.1)
- P6: for any Run, the End fault button shows exactly when the phase is `warming` or `injecting` and `endRequested` is empty, the "Ending the fault…" line exactly when it is set in those phases, and neither in `recovering` or `done` (7.1, 7.3, 7.8)
- P7: for any status code and body, the error maps by `code` alone: known codes to their kind, a 403 and any unknown or missing code to `server`; a 401 is retried once after one renewal, and a second 401 is `server` (9.6, 9.7, 9.8)
- P8: for any JSON value, each route guard returns a mapped value or a `server` error and never throws (9.1, 9.2)
- P9: for any valid Run, Run list or scenario list, the mapped value holds the wire values, absent optional fields stay absent, and a `null` `endReason` or `endRequested` becomes absent (9.1)
- P10: for any order of read, start and end replies, the shown Run is the reply of the newest request made, and a failed read leaves it unchanged (2.6, 7.8, 10.5)
- P11: for any start failure code, the dialog alert text is the one of its code, and any other failure shows the generic text (5.4, 5.5, 5.6, 5.7)
- P12: for any latest Run, browser time and dismissal set, the Result_Chip shows exactly when the Run is `done`, is under 10 minutes old and is not dismissed, and Start drill shows otherwise (15.1, 15.2, 3.2)
- P13: for any Run and incident list, the step state matches the step table, and an incident with `occurredAt` before the `warming` start never counts as the Drill_Incident (16.2, 16.3, 16.4)
- P14: for any order of the first drill read and the first incident-store load, an ack present at the baseline never opens the Running_Popover, an ack arriving later by Socket does, and each trigger fires at most once per run id and never as a popover when the tab is hidden or a dialog is open (14.1, 14.3, 15.6, 16.8, 16.9)
- P15: for any JSON value in `failure`, the mapped Run has one of the three known codes or no `failure`, and the Run reply is never a `server` error because of it (18.1, 18.2, 18.3)
- P16: for any `endReason` and `failure`, the Result_Popover text and alert colour are those of requirement 19, and the chip label shows "Failed" in red only for `failed` (19.1 to 19.7)

## Error Handling

- **Discovery** never shows an error (1.3). **Reads** fail soft: the last Run is kept and the popover shows the stale line with Retry (10.5, 10.6).
- **Start and End** show a text in the dialog or popover and re-enable their button (5.8, 7.6). A reply of the wrong shape counts as a failure of the same kind.
- **Scenario load** failure is shown only in the dialog (10.3, 13.6).
- **An unknown `failure` value** degrades to the generic failed text, never to an error (18.2, 19.7).
- **A throw in a drill component** is caught by the existing `ErrorBoundary`. A guarded wire layer means this happens only for a bug, not for a bad reply.
- **Drill off** removes the whole branch: no component, text, request, timer or notification (1.5, 1.6).

## Testing Strategy

PBT applies to the pure parts only (P1 to P16, `fast-check` already in `web/`, at least 100 runs, each tagged `Feature: control-room-drill, Property n`). Components, wiring and fixtures use example tests; screens are checked by screenshot.

- **Unit and property (Vitest):** discovery parse, cadence, label, phase rows, step state, chip rule, transition record, wire guards and mappers, error mapping, reply ordering (`web/tests/data/`, `web/tests/state/`).
- **Component (Testing Library, `data-testid`):** Drill_Control per phase and step, Start_Dialog and each refusal, popover texts, stale line, notification show and close, Drill_Off shows nothing and makes no request, an `opened` push triggers a read, a hidden tab makes none, no drill text on the incident card and Incident screen in `ended-failed-denied` (11.11).
- **Golden tests:** every existing file of `demo-harness/tests/golden/` goes through the live DrillSource with a fake fetch; the suite is skipped when the folder is absent (12.3 to 12.5). The `done/failed` file with `failure` does not exist yet (`drill-engine` part 2.2), so a hand-written wire fixture covers 18.4 until it does; the golden test then picks the file up with no change.
- **Visual check:** `scripts/ui-shots.sh` per `ui.md` "Visual check" (12.1, 12.2, 12.6).

## Open Questions

None for the owner. Brief part 2 (`drill-engine`: `failure` field, golden file, 3 s warm-up) must land before the live retest; it does not block this spec.
