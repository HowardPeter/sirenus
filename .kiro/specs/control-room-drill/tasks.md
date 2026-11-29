# Implementation Plan: control-room-drill

## Overview

Web-only change under `web/src/`; structure and decisions are in design.md ("Components and Interfaces"). Order: types and text, wire layer, drill state, UI, fixtures. Tests mirror source folders in `web/tests/` (`data/`, `state/`, `app/`).

## Tasks

- [x] 1. Types and text
  - [x] 1.1 Add the `DrillSource` interface, Run, Drill_Scenario and error types, and the React context and hook in `web/src/data/drill-source.ts`
    - See design "Components and Interfaces" and "Data Models"
    - _Requirements: 1.8, 9.5_
  - [x] 1.2 Add every drill string to `web/src/text/ui-text.ts`, with the call-notice mapping from `callMode` to a text key
    - See design "Components and Interfaces"
    - _Requirements: 3.5, 4.4, 4.5, 5.4, 5.5, 5.6, 5.7, 6.4, 6.5, 6.6, 7.6, 7.8, 10.2, 10.3, 10.6_

- [x] 2. Wire layer
  - [x] 2.1 Implement the `/drill.json` fetch and parse in `web/src/data/live/drill-config.ts`
    - See design "Decisions", discovery
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.7_
  - [x] 2.2 Write property tests for discovery parse and call notice in `web/tests/data/drill-config.property.test.ts`
    - **Property 1: Drill_Config parses to on exactly for a JSON object with an https `drillApiUrl`, and never throws**
    - **Property 2: Call notice follows `callMode`, unknown gets the unknown text**
    - **Validates: Requirements 1.2, 1.3, 1.7, 4.5**
  - [x] 2.3 Implement the guards, mappers and error-code mapping in `web/src/data/live/drill-wire.ts`
    - See design "Wire layer"
    - _Requirements: 9.1, 9.2, 9.3, 9.6, 9.7_
  - [x] 2.4 Write property tests for guards, mappers and error mapping in `web/tests/data/drill-wire.property.test.ts`
    - **Property 7: Errors map by `code` alone; 403 and unknown codes are `server`; a 401 is retried once**
    - **Property 8: Each guard returns a mapped value or a `server` error and never throws**
    - **Property 9: Mapped values hold the wire values; `null` `endReason` and `endRequested` become absent**
    - **Validates: Requirements 9.1, 9.2, 9.6, 9.7, 9.8**
  - [x] 2.5 Implement the live `DrillSource` (scenarios, latest runs, start, end, token and one renewal retry on 401) in `web/src/data/live/drill-source.ts`
    - See design "Wire layer"
    - _Requirements: 9.3, 9.4, 9.5, 9.8_
  - [x] 2.6 Write golden tests in `web/tests/data/drill-golden.test.ts` that feed every file of `demo-harness/tests/golden/` through the live DrillSource with a fake fetch, skipped when the folder is absent
    - See design "Testing Strategy"
    - _Requirements: 12.3, 12.4, 12.5_

- [x] 3. Drill state and refresh
  - [x] 3.1 Implement the pure helpers (poll interval, control label, phase rows, End fault rule) in `web/src/state/drill-cadence.ts`
    - See design "Drill state and refresh" and "Drill_Control, Start_Dialog, Running_Popover"
    - _Requirements: 2.2, 2.3, 2.4, 3.3, 3.4, 3.5, 3.6, 6.2, 7.1, 7.3, 7.8, 13.1_
  - [x] 3.2 Write property tests for the helpers in `web/tests/state/drill-cadence.property.test.ts`
    - **Property 3: Poll interval is 5 s, 30 s or none**
    - **Property 4: Control label has the title only when the scenario is found**
    - **Property 5: Phase rows order, current mark, "Skipped" and "–"**
    - **Property 6: End fault button and "Ending the fault…" line follow phase and `endRequested`**
    - **Validates: Requirements 2.2, 2.3, 2.4, 3.3, 3.4, 3.5, 3.6, 6.2, 7.1, 7.3, 7.8, 13.1**
  - [x] 3.3 Implement the provider in `web/src/app/drill-state.tsx`: discovery, latest Run, sequence-numbered reads, timer, visibility, Socket `opened`/`closed`, scenario cache, stale flag
    - See design "Drill state and refresh" and "Scenario cache"
    - _Requirements: 1.4, 1.5, 1.6, 2.1, 2.5, 2.6, 2.7, 2.8, 4.1, 10.1, 10.2, 10.3, 10.4, 10.5, 10.7, 13.6_
  - [x] 3.4 Write a property test for reply ordering in `web/tests/state/drill-state.property.test.ts`
    - **Property 10: The shown Run is the reply of the newest request made; a failed read leaves it unchanged**
    - **Validates: Requirements 2.6, 7.8, 10.5**
  - [x] 3.5 Write component tests for the provider in `web/tests/app/drill-state.test.tsx` (Drill_Off makes no request, `opened` triggers a read, hidden tab makes none, 5 s and 30 s cadence)
    - _Requirements: 1.5, 1.6, 2.2, 2.3, 2.4, 2.5, 2.7_

- [x] 4. Drill UI
  - [x] 4.1 Implement `web/src/app/DrillControl.tsx`
    - See design "Drill_Control, Start_Dialog, Running_Popover"
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 13.4_
  - [x] 4.2 Implement `web/src/app/StartDialog.tsx` with scenario list, notices, Last_Run line and start flow
    - See design "Drill_Control, Start_Dialog, Running_Popover"
    - _Requirements: 4.2, 4.3, 4.4, 4.5, 4.6, 4.7, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 10.1, 10.2, 10.3, 10.4, 13.5_
  - [x] 4.3 Implement `web/src/app/RunningPopover.tsx` with phase rows, End fault and stale line
    - See design "Drill_Control, Start_Dialog, Running_Popover"
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 10.6, 10.7, 13.1, 13.2, 13.3_
  - [x] 4.4 Wire the provider and a Drill_Control slot after the link chip in `web/src/app/Shell.tsx` and `web/src/app/ShellParts.tsx`, shown only when Drill_On
    - See design "Drill_Control, Start_Dialog, Running_Popover", placement
    - _Requirements: 1.5, 3.1, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 10.8_
  - [x] 4.5 Write a property test for start-failure texts in `web/tests/app/start-dialog.property.test.ts`
    - **Property 11: Start failure code maps to its dialog alert text, any other failure to the generic text**
    - **Validates: Requirements 5.4, 5.5, 5.6, 5.7**
  - [x] 4.6 Write component tests for Drill_Control, StartDialog and RunningPopover in `web/tests/app/drill-ui.test.tsx` (use `data-testid`)
    - _Requirements: 3.2, 3.7, 4.6, 5.2, 5.8, 7.5, 7.6, 10.5, 10.6, 10.8, 13.3, 13.5_

- [x] 5. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Fixture mode
  - [x] 6.1 Implement the fixture `DrillSource` and drill data in `web/src/data/fixture/drill-fixture.ts`, shaped like the mapped golden replies
    - Depends on 2.3 (fixture Runs are built through the wire mapper)
    - See design "Fixture mode"
    - _Requirements: 11.4, 11.5_
  - [x] 6.2 Register the drill Scenarios, the open-on-load surfaces and `live-drill` in `web/src/data/fixture/scenarios.ts` and `web/src/fixture/main.tsx`
    - See design "Fixture mode"
    - _Requirements: 11.1, 11.2, 11.3, 11.5_
  - [x] 6.3 Write tests in `web/tests/fixture/drill-fixture.test.tsx` that build every fixture Run through the wire mapper and render each Scenario
    - _Requirements: 11.1, 11.2, 11.4_
  - [x] 6.4 Run `scripts/ui-shots.sh drill` (read-only for Kiro; the shot list in `scripts/wireframe-shots/app.mjs` already has every drill Scenario) and compare each `web/screenshots/drill-*` PNG with its wireframe per ui.md "Visual check"; fix the web until they match
    - _Requirements: 12.1, 12.2_

- [x] 7. Final checkpoint - Run the full web checks
  - In `web/`, run `npm run build`, `npm test` and `npm run typecheck`; all must pass
  - Repeat the same three with `demo-harness/tests/golden/` absent: the golden tests skip and the build passes
  - _Requirements: 12.4, 12.5_

- [x] 8. Text and `failure` field
  - [x] 8.1 Add the new strings to `web/src/text/ui-text.ts`: phase name "Starting", fault-on notice, step list, chip labels, result texts and alerts, "Skipped", Result_Popover rows
    - See design "Components and Interfaces" and "Popovers and dialog"
    - _Requirements: 3.5, 6.4, 6.5, 6.6, 7.2, 7.8, 14.2, 15.4, 16.2, 16.3, 16.4, 16.6, 19.1, 19.3, 19.4, 19.5, 19.6, 19.7_
  - [x] 8.2 Add the optional `failure` to the Run type in `web/src/data/drill-source.ts` and decode it leniently in `web/src/data/live/drill-wire.ts`
    - See design "Wire layer"
    - _Requirements: 18.1, 18.2, 18.3_
  - [x] 8.3 Write a property test for `failure` decoding in `web/tests/data/drill-failure.property.test.ts`
    - **Property 15: Any `failure` value maps to a known code or absent, and the Run reply is never a `server` error because of it**
    - **Validates: Requirements 18.1, 18.2, 18.3**
  - [x] 8.4 Write a hand-written wire fixture test for a `done` Run with `failure` in `web/tests/data/drill-failed-wire.test.ts`, which also feeds the golden `done/failed` file through the live DrillSource when `demo-harness/tests/golden/` has one
    - See design "Testing Strategy"
    - _Requirements: 18.4, 12.3, 12.4_

- [x] 9. Pure helpers
  - [x] 9.1 Add the result chip visibility rule (age, dismissal) to `web/src/state/drill-cadence.ts`
    - See design "Drill_Control"
    - _Requirements: 15.1, 15.2, 3.2_
  - [x] 9.2 Add the Drill_Incident and step derivation (open time, ack time and channel, current step) to `web/src/state/drill-cadence.ts`
    - See design "Step state and Drill_Incident"
    - _Requirements: 16.2, 16.3, 16.4, 16.5_
  - [x] 9.3 Add the chip label per Phase, step and width, and the filled-chip rule, to `web/src/state/drill-cadence.ts`
    - When `endRequested` is set in `injecting`, the label is "Ending fault" with no time, in the default variant, and "Drill · Ending fault" below 768 px
    - Step labels and the filled variant apply only while `endRequested` is empty
    - See design "Drill_Control"
    - _Requirements: 3.3, 3.4, 3.5, 3.6, 3.9, 16.6, 16.7, 16.10, 19.1, 19.2_
  - [x] 9.4 Add the once-per-run-id firing record and transition checks to `web/src/state/drill-cadence.ts`
    - The notice and the failed-result popover are checked on applied drill reads
    - The step-2 popover is checked on changes of the step state; its baseline is taken only once both the first drill read and the first load of the incident store have finished, and an ack present at the baseline never fires
    - See design "Transition record, auto-open and notification"
    - _Requirements: 14.1, 14.3, 15.6, 16.8, 16.9_
  - [x] 9.5 Write a property test for the result chip rule in `web/tests/state/drill-result-chip.property.test.ts`
    - **Property 12: The Result_Chip shows exactly for a `done` Run under 10 minutes old and not dismissed**
    - **Validates: Requirements 15.1, 15.2, 3.2**
  - [x] 9.6 Write a property test for step derivation in `web/tests/state/drill-steps.property.test.ts`
    - **Property 13: Step state matches the step table, and an incident older than the `warming` start never counts**
    - **Validates: Requirements 16.2, 16.3, 16.4**
  - [x] 9.7 Write property tests for chip label and result texts in `web/tests/state/drill-labels.property.test.ts`
    - **Property 4: Control label has the title only when the scenario is found; "Ending fault" with no time and the default variant whenever `endRequested` is set in `injecting`** (include the `endRequested` case)
    - **Property 16: Result text and alert colour follow End_Reason and `failure`; "Failed" is red only for `failed`**
    - **Validates: Requirements 19.1, 19.2, 19.3, 19.4, 19.5, 19.6, 19.7, 3.9, 16.10**
  - [x] 9.8 Write a property test for the firing record in `web/tests/state/drill-firing.property.test.ts`
    - **Property 14: Notice, step-2 popover and failed-result popover fire at most once per run id and never on a first read; an ack present at the baseline never opens the popover, whichever of the first drill read and the first incident-store load finishes first; a later ack (Socket `acked`) opens it once; popovers never fire when the tab is hidden or a dialog is open**
    - Cases: incident store loads before the first drill read; after it; a later ack by Socket
    - **Validates: Requirements 14.1, 14.3, 15.6, 16.8, 16.9**

- [x] 10. Drill state changes
  - [x] 10.1 In `web/src/app/drill-state.tsx`, keep the firing record, detect transitions between applied reads and keep the Result_Popover dismissal in `sessionStorage` by run id
    - The step-2 trigger evaluates on step-state changes (Run or incident store, including Socket `acked`), not only on applied drill reads; its baseline is taken after both first loads
    - See design "Transition record, auto-open and notification"
    - _Requirements: 13.3, 13.4, 13.5, 14.1, 14.3, 14.4, 15.2, 15.6, 16.8, 16.9_
  - [x] 10.2 In `web/src/app/drill-state.tsx`, expose the Drill_Incident and step state read from `useLiveState`, without writing to the incident store
    - See design "Step state and Drill_Incident"
    - _Requirements: 8.2, 8.3, 16.2, 16.3, 16.4_
  - [x] 10.3 Write component tests for transitions, dismissal and step state in `web/tests/app/drill-state-transitions.test.tsx`
    - Add cases: an ack present at the baseline never opens the popover (incident store loading before and after the first drill read); a later ack by Socket opens it once
    - _Requirements: 13.3, 14.3, 14.4, 15.2, 15.6, 16.8, 16.9_

- [x] 11. Drill UI
  - [x] 11.1 Implement `web/src/app/DrillNotice.tsx` (fault-on notification, indigo, top right, no auto-close, close button)
    - Use the `Notification` component of `@mantine/core`, rendered by the Shell slot at a fixed position (top right under the Top_Bar, full width below 768 px), transition duration 0; add no package, provider or CSS import
    - See design "Transition record, auto-open and notification"
    - _Requirements: 14.1, 14.2, 14.4, 14.5, 14.6, 14.7, 14.8_
  - [x] 11.2 Implement `web/src/app/ResultPopover.tsx` (title link, ✕, phase rows, "Ended" row, texts per End_Reason and `failure`, Start drill)
    - See design "Popovers and dialog"
    - _Requirements: 13.1, 15.3, 15.4, 15.5, 19.3, 19.4, 19.5, 19.6, 19.7_
  - [x] 11.3 Update `web/src/app/DrillControl.tsx`: Result_Chip, new labels with time in phase, filled variant, narrow texts, "Ending fault" label
    - Its own 1 s clock runs only while an Active_Run exists or the Result_Chip shows, and stops otherwise
    - Test 13.1 covers that the chip turns into Start drill at 10 minutes without a status read
    - See design "Drill_Control"
    - _Requirements: 3.2, 3.3, 3.4, 3.5, 3.6, 3.9, 13.4, 15.1, 15.2, 16.6, 16.7, 16.10, 19.1, 19.2_
  - [x] 11.4 Update `web/src/app/RunningPopover.tsx`: Step_List, "Ending the fault…" line, starting and recovering texts, auto-open and close on `done`
    - See design "Popovers and dialog"
    - _Requirements: 6.4, 6.5, 6.6, 7.8, 13.2, 13.3, 16.1, 16.2, 16.3, 16.4, 16.5, 16.8_
  - [x] 11.5 Wire `DrillNotice` and `ResultPopover` into the Shell slot in `web/src/app/Shell.tsx` and `web/src/app/ShellParts.tsx`
    - See design "Drill_Control", placement
    - _Requirements: 3.1, 8.3, 8.5, 14.7, 15.5, 15.6_

- [x] 12. Incident screen layout
  - [x] 12.1 In `web/src/screens/incident/IncidentScreen.tsx`, move Details (raw) after the header card, open by default, and make the scroll boxes focusable with the section title as name
    - See design "Incident screen layout"
    - _Requirements: 17.1, 17.2, 17.6, 17.7_
  - [x] 12.2 In `web/src/styles/shell.css`, add the wrapping and maximum heights for Details, Error logs, CloudTrail table (sticky header) and phone list
    - See design "Incident screen layout"
    - _Requirements: 17.3, 17.4, 17.5, 12.6_

- [x] 13. Component tests
  - [x] 13.1 Write component tests for the Result_Chip, Result_Popover, notice, Step_List and chip labels in `web/tests/app/drill-ui-result.test.tsx` (use `data-testid`)
    - Add: the Result_Chip turns into Start drill at 10 minutes without a status read (fake timers)
    - Add: the "Ending fault" chip label, with no time and in the default variant, when `endRequested` is set
    - _Requirements: 3.9, 14.2, 14.5, 15.1, 15.2, 15.3, 15.5, 16.1, 16.6, 16.7, 16.10, 19.3, 19.6_
  - [x] 13.2 Write a test that the incident card and the Incident screen show no drill text in `ended-failed-denied` in `web/tests/app/no-drill-text.test.tsx`
    - _Requirements: 8.5, 11.11, 17.7_
  - [x] 13.3 Write tests for the Incident screen order, open Details and focusable named scroll boxes in `web/tests/app/incident-layout.test.tsx`
    - _Requirements: 17.1, 17.2, 17.6_

- [x] 14. Fixture states
  - [x] 14.1 Add the Runs and incidents for `starting`, `fault-waiting`, `fault-unacked`, `fault-acked`, `ended-failed-denied`, `ended-ok` and `ended-old` to `web/src/data/fixture/drill-fixture.ts`, on the fixed fixture clock
    - See design "Fixture mode"
    - _Requirements: 11.4, 11.6, 11.7, 11.8, 11.9, 11.10, 11.12, 11.13_
  - [x] 14.2 Register those Scenarios and `incident-long-context` (57 log lines, 25 CloudTrail rows, long `details.reason`) in `web/src/data/fixture/scenarios.ts`
    - See design "Fixture mode"
    - _Requirements: 11.6, 11.7, 11.8, 11.9, 11.10, 11.12, 11.13, 11.14_
  - [x] 14.3 Set the open-on-load surfaces (Running_Popover, Result_Popover, notice for `fault-waiting`) in `web/src/fixture/main.tsx`
    - See design "Fixture mode", open on load
    - _Requirements: 11.7, 11.9, 11.10_
  - [x] 14.4 Write tests that build every new fixture Run through the wire mapper and render each Scenario in `web/tests/fixture/drill-fixture-states.test.tsx`
    - _Requirements: 11.4, 11.6, 11.7, 11.8, 11.9, 11.10, 11.11, 11.12, 11.13, 11.14_

- [x] 15. Visual check
  - [x] 15.1 Run `scripts/ui-shots.sh drill` and `scripts/ui-shots.sh incident` (the new Scenarios are already in `scripts/wireframe-shots/app.mjs`, read-only for Kiro) for `starting`, `fault-waiting`, `fault-unacked`, `fault-acked`, `ended-failed-denied`, `ended-ok`, `ended-old` and `incident-long-context` at 1440×900 and 390×844 into `web/screenshots/`; compare each PNG with the link in its row of `web/screenshots/README.md` (a wireframe PNG or the `docs/briefs/m8-drill-fix.md` sketch) per ui.md "Visual check"; fix the web until they match, and check that `incident-long-context` fits in 2 viewport heights at 1440×900
    - _Requirements: 12.1, 12.2, 12.6_

- [x] 16. Final checkpoint - Run the full web checks
  - In `web/`, run `npm run build`, `npm test` and `npm run typecheck`; all must pass
  - Repeat the same three with `demo-harness/tests/golden/` absent: the golden tests skip and the build passes
  - _Requirements: 12.4, 12.5_

## Notes

None.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["2.1", "2.3", "3.1"] },
    { "id": 2, "tasks": ["2.2", "2.4", "2.5", "3.2"] },
    { "id": 3, "tasks": ["2.6", "3.3", "6.1"] },
    { "id": 4, "tasks": ["3.4", "3.5", "4.1", "4.2", "4.3"] },
    { "id": 5, "tasks": ["4.4", "4.5"] },
    { "id": 6, "tasks": ["4.6", "6.2"] },
    { "id": 7, "tasks": ["6.3"] },
    { "id": 8, "tasks": ["6.4"] },
    { "id": 9, "tasks": ["8.1", "8.2", "9.1", "12.1", "12.2"] },
    { "id": 10, "tasks": ["8.3", "8.4", "9.2", "9.5", "13.3"] },
    { "id": 11, "tasks": ["9.3", "9.6", "14.1"] },
    { "id": 12, "tasks": ["9.4", "9.7", "14.2"] },
    { "id": 13, "tasks": ["9.8", "10.2", "11.1", "11.2"] },
    { "id": 14, "tasks": ["10.1"] },
    { "id": 15, "tasks": ["10.3", "11.3", "11.4"] },
    { "id": 16, "tasks": ["11.5", "14.3"] },
    { "id": 17, "tasks": ["13.1", "13.2", "14.4"] },
    { "id": 18, "tasks": ["15.1"] }
  ]
}
```
