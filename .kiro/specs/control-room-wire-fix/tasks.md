# Implementation Plan

Paths are repo-relative. Design sections are cited by name. Run `services/` tasks from `services/` and `web/` tasks from `web/`.

- [x] 1. Write golden tests for the list, review and review-empty replies
  - Before any change, save the output of `git status --porcelain -- infra contracts` and of `git diff -- infra contracts | sha256sum` to a scratch note outside the repo (for example under `/tmp`). The working tree already holds the owner's uncommitted changes there. Never revert, stage or edit any file under `infra/` or `contracts/`.
  - Add Vitest file-snapshot tests in `services/tests/web-read/` that write `services/tests/golden/web-read-list.json`, `web-read-review.json` and `web-read-review-empty.json`. Inputs and file contents: design "Golden files" 1 and 2.
  - Run on UNFIXED handlers. **EXPECTED OUTCOME**: tests PASS, because the files capture today's replies.
  - `web-read-incident.json` is not written here (task 8).
  - _Requirements: 2.13, 3.6, 3.8, 3.9_

- [x] 2. Write golden tests for the four context replies
  - Add file-snapshot tests in `services/tests/web-context/` that write `services/tests/golden/web-context-ok.json`, `web-context-no-logs.json`, `web-context-other-account.json` and `web-context-throttled.json`. Inputs and file contents: design "Golden files" 1 and 2.
  - Run on UNFIXED handlers. **EXPECTED OUTCOME**: tests PASS.
  - _Requirements: 2.13, 3.6_

- [x] 3. Write bug condition exploration tests in the web
  - **Property 1: Bug Condition** - Wire replies map to the screen types
  - Also covers **Property 2** (wrong shapes are server errors).
  - **CRITICAL**: These tests MUST FAIL on unfixed code. Do not fix the test or the code when they fail.
  - File: `web/tests/data/live-wire.test.ts`. Read the golden files from tasks 1 and 2 with `fs` and serve them through a fake `fetch` into the real live source (design "Golden files" 3). Do not use `web-read-incident.json`.
  - Assert the cases of design "Exploratory Bug Condition Checking" 1 to 3: the review and context goldens map to the screen types, and `{ "incidents": "x" }` on the review route returns a `server` DataError.
  - Run on UNFIXED code. Document the counterexamples.
  - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7_

- [x] 4. Write exploration test for `details` in the engine
  - **Property 3: Bug Condition** - Details stored within the budget
  - **CRITICAL**: This test MUST FAIL on unfixed code.
  - File: `services/tests/engine/open-details.test.ts`. Open an incident from an event with 2 KB `details` and assert the incident item holds it (design "Exploratory Bug Condition Checking" 4).
  - Run on UNFIXED code. Document the counterexample.
  - _Requirements: 1.7, 2.8_

- [x] 5. Write preservation property tests (BEFORE implementing fix)
  - **Property 5: Preservation** - Right-shaped list and incident replies
  - Also covers **Property 6** (engine paths unchanged).
  - **IMPORTANT**: Follow observation-first methodology. Observe on UNFIXED code, then write the tests.
  - Web: `web/tests/data/live-preservation.property.test.ts`. Generated well-formed list and one-incident replies decode to an equal value for the screen fields (design "Preservation Checking" 1).
  - Engine: `services/tests/engine/open-preservation.property.test.ts`. Generated open events without `details`, and resolve events with and without `details`, write the same items as today (design "Preservation Checking" 2 and 3).
  - Run on UNFIXED code. **EXPECTED OUTCOME**: tests PASS.
  - _Requirements: 2.12, 3.1, 3.3, 3.4, 3.5, 3.6, 3.7_

- [x] 6. Decode and map wire replies in the web

  - [x] 6.1 Export the event check from `web/src/data/live/parse-message.ts`
    - Follow design "Fix Implementation" for `wire.ts`, item 5. The parser behaviour and the envelope stay unchanged.
    - _Requirements: 3.4_

  - [x] 6.2 Add the wire module `web/src/data/live/wire.ts`
    - Follow design "Fix Implementation" for `wire.ts`, items 1 to 7, including the non-object `details` rule (item 6) and optional `ContextReply.window` (item 7).
    - _Bug_Condition: isBugCondition(X) where X is a wire review or context reply, or a reply of the wrong shape, or a one-incident reply with non-object `details`_
    - _Expected_Behavior: expectedBehavior(result) from design_
    - _Preservation: right-shaped list and incident replies map to an equal value_
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.10, 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.14, 3.1, 3.4_

  - [x] 6.3 Decode instead of cast in `web/src/data/live/live-source.ts`
    - Follow design "Fix Implementation" for `live-source.ts`. The ack mapping is not touched.
    - _Requirements: 1.6, 2.7, 3.3, 3.5_

  - [x] 6.4 Write the property-based tests for the wire module
    - **Property 1: Bug Condition** - Generated review and context wire replies map per design (100 runs)
    - **Property 2: Bug Condition** - Generated malformed bodies give `server` and never throw (100 runs)
    - **Property 5: Preservation** - A one-incident reply with `details` as array, string or null decodes without `details` and without error
    - File: `web/tests/data/wire.property.test.ts`.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.14_

  - [x] 6.5 Write the golden decode test for the list reply
    - **Property 5: Preservation** - Right-shaped list and incident replies
    - File: `web/tests/data/live-wire-list.test.ts`. Read `services/tests/golden/web-read-list.json` with `fs`, serve it through a fake `fetch` into the real live source, and assert the mapped list equals the expected value.
    - _Requirements: 2.10, 2.13, 3.1_

  - [x] 6.6 Verify web exploration and preservation tests now pass
    - **Property 1: Expected Behavior** - Wire replies map to the screen types
    - **Property 5: Preservation** - Right-shaped list and incident replies
    - **IMPORTANT**: Re-run the SAME tests from tasks 3 and 5 (web file), 6.4 and 6.5. Do NOT write new tests.
    - **EXPECTED OUTCOME**: Tests PASS.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.14, 3.1, 3.3_

- [x] 7. Store `details` in the engine within the budget

  - [x] 7.1 Store `details` and apply the 16384-byte budget in `services/engine/open.ts` and `services/engine/table.ts`
    - Follow design "Fix Implementation" for `open.ts`, items 1 to 4. Size is the UTF-8 byte length of `JSON.stringify(details)`; `details` is dropped when the size is greater than 16384.
    - Write `incident_details_dropped` only after the transaction created the incident, never on a level 1 return, duplicate, late or cancelled open. `resolve.ts` is not changed.
    - _Bug_Condition: isBugCondition(X) where X is an open Incident_Event with `details`_
    - _Expected_Behavior: expectedBehavior(result) from design_
    - _Preservation: open without `details` and resolve write the same items; the transaction keeps its four items and three conditions_
    - _Requirements: 1.7, 1.9, 2.8, 2.9, 2.12, 3.6, 3.7_

  - [x] 7.2 Write unit tests for the budget and the drop log
    - File: `services/tests/engine/open-details.test.ts`.
    - Boundary: `details` of 16383 and 16384 bytes is stored; 16385 bytes is dropped, the incident opens, and one `incident_details_dropped` line has `incidentId` and `bytes` only.
    - An oversized `details` on a duplicate event writes no drop line; the same holds for a late event, a level 1 event and a cancelled transaction.
    - _Requirements: 2.8, 2.9_

  - [x] 7.3 Write the property-based tests for the budget
    - **Property 3: Bug Condition** - Details stored within the budget
    - **Property 6: Preservation** - Engine paths unchanged
    - File: `services/tests/engine/open-details.property.test.ts`. Generated sizes around the budget (16383, 16384 and 16385 always included) and multi-byte text, 100 runs.
    - _Requirements: 2.8, 2.9, 2.12, 3.7_

  - [x] 7.4 Verify engine exploration and preservation tests now pass
    - **Property 3: Expected Behavior** - Details stored within the budget
    - **Property 6: Preservation** - Engine paths unchanged
    - **IMPORTANT**: Re-run the SAME tests from task 4 and task 5 (engine file). Do NOT write new tests.
    - **EXPECTED OUTCOME**: Tests PASS.
    - _Requirements: 2.8, 2.12, 3.7_

- [x] 8. Return `details` in the one-incident reply

  - [x] 8.1 Add `details` to the one-incident route in `services/web-read/handler.ts`
    - Follow design "Fix Implementation" for `handler.ts`. `toIncidentView` is not changed; list and review replies stay without `details`.
    - _Bug_Condition: isBugCondition(X) where the incident item has `details`_
    - _Expected_Behavior: expectedBehavior(result) from design_
    - _Preservation: list and review replies and every other route field unchanged_
    - _Requirements: 1.8, 2.10, 2.11, 3.6_

  - [x] 8.2 Write `web-read-incident.json` and amend the P5 whitelist test
    - Add the golden test for `services/tests/golden/web-read-incident.json` in `services/tests/web-read/` and write the file with `vitest -u` (design "Validation Approach"). Review the JSON diff.
    - Amend the `control-room-ui` P5 test so the one-incident whitelist also allows `details`; list and review stay without it.
    - _Requirements: 2.10, 2.13, 3.6_

  - [x] 8.3 Write the property-based test for the reply whitelist
    - **Property 4: Bug Condition** - Details only in the one-incident reply
    - File: `services/tests/web-read/details.property.test.ts`. Generated incident items, 100 runs.
    - _Requirements: 2.10, 2.11, 3.6_

  - [x] 8.4 Write the golden decode test for the one-incident reply
    - **Property 5: Preservation** - Right-shaped list and incident replies
    - File: `web/tests/data/live-wire-incident.test.ts`. Read `services/tests/golden/web-read-incident.json` (written in 8.2) with `fs`, serve it through a fake `fetch` into the real live source, and assert the mapped incident, including `details`.
    - _Requirements: 2.10, 2.13, 3.1_

- [x] 9. Write component tests for the Review and Incident screens
  - **Property 1: Expected Behavior** - Screens render the mapped golden replies
  - Files: `web/tests/screens/review-wire.test.tsx`, `web/tests/screens/incident-wire.test.tsx`. Feed the golden files through the real live source (design "Integration Tests").
  - Review renders the mapped review golden without throwing, with "no ack" for the item without MTTA.
  - Incident shows no "Invalid Date" for the context golden, shows `details` collapsed from the incident golden, and keeps the panel hidden when `details` is absent.
  - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.11, 3.1_

- [x] 10. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm test` and `npm run typecheck` in both `web/` and `services/` (including the esbuild Lambda bundles in `services/`); all pass.
  - Run `git status --porcelain -- infra contracts` and `git diff -- infra contracts | sha256sum` again and confirm both outputs equal the scratch note from task 1. Never revert, stage or edit any file under `infra/` or `contracts/`. If an output differs, stop and ask the owner.
  - Ask the owner if other questions arise.
  - _Requirements: 3.8, 3.9_
