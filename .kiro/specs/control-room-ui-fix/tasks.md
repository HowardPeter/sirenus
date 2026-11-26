# Implementation Plan

All paths are under `web/`. Design sections are cited by name. Run commands from `web/`.

- [x] 0. Set up the test environment (not a fix)
  - Restore jsdom `localStorage` and `sessionStorage` under Node 26, and add `Worker` and `WebSocket` stubs, in `tests/support/setup.ts`. See design "Test setup".
  - Run the existing suite; the 7 storage-shadowed tests pass without `NODE_OPTIONS`.
  - _Requirements: 3.9_

- [x] 1. Write entry exploration test (production wiring, StrictMode)
  - **Property 1: Bug Condition** - Production entry renders after sign-in
  - Also covers **Property 5** (wait times reach Overview).
  - **CRITICAL**: This test MUST FAIL on unfixed code. Do not fix the test or the code when it fails.
  - File: `tests/app/entry.test.tsx`. Setup and mocks as in design "Exploratory Bug Condition Checking", test case 1 (including the JWT `id_token` with `sub` and matching `nonce`).
  - Assert Overview on screen, URL replaced with `returnTo`, no throw, interim ports in use, and `tierWaitSeconds` equal to the config values.
  - Run on UNFIXED code; expect the "not wired yet" failure. Document the counterexample.
  - _Requirements: 1.1, 1.5, 1.7, 2.1, 2.10, 2.17_

- [-] 2. Write session exploration tests (single-flight, renew, failed callback)
  - **Property 2: Bug Condition** - Sign-in runs once and never loops
  - Also covers **Property 3** (renew follows mount).
  - **CRITICAL**: These tests MUST FAIL on unfixed code.
  - File: `tests/auth/session.test.ts` (add cases; fake `UserManager`). Cases: design "Exploratory Bug Condition Checking" 2, 3 and 3a.
  - Assert two concurrent `start()` calls exchange once with equal results.
  - Assert start, dispose, start while pending leaves silent renew running.
  - Assert no `signinRedirect` starts while the status is `loading`.
  - Case 3a, failed callback (no matching state, token exchange error, no code): no automatic `signinRedirect`; `App` renders the standalone sign-in-required screen with its text and button in the DOM, and no shell, no screen, no Data_Source and no blank page; one click on the button causes exactly one `signinRedirect`.
  - Document the counterexamples.
  - _Requirements: 1.5, 1.6, 1.8, 2.7, 2.8, 2.9, 2.18, 3.7_

- [~] 3. Write router exploration test
  - **Property 1: Bug Condition** - Path chooses the screen
  - **CRITICAL**: This test MUST FAIL on unfixed code.
  - File: `tests/app/router.test.tsx`. Cases: design "Exploratory Bug Condition Checking" 4 and the Router unit list in "Unit Tests".
  - Assert each path renders its screen, select and back navigate, nav does not reload.
  - _Requirements: 1.2, 2.2, 2.3, 2.4, 2.5, 2.6_

- [~] 4. Write screen-throw exploration test
  - **Property 4: Bug Condition** - A throwing screen shows a notice in the shell
  - **CRITICAL**: This test MUST FAIL on unfixed code.
  - File: `tests/app/error-boundary.test.tsx`. Case: design "Exploratory Bug Condition Checking" 5.
  - Assert the notice shows and header and nav remain.
  - _Requirements: 1.3, 2.16_

- [~] 5. Write interim-light and `/light` exploration test
  - **Property 4: Bug Condition** - Light ports never throw
  - **CRITICAL**: This test MUST FAIL on unfixed code.
  - File: `tests/light/interim-ports.test.tsx`. Behaviours in design "Interim ports".
  - Assert the `/light` page shows the no-data dot with no session.
  - _Requirements: 1.4, 2.11, 2.12, 2.13, 2.14, 2.15_

- [~] 6. Write preservation property tests (BEFORE implementing fix)
  - **Property 6: Preservation** - Non-buggy behaviour is unchanged
  - **IMPORTANT**: Follow observation-first methodology. Observe on UNFIXED code, then write the tests.
  - Files: extend `tests/auth/session.test.ts` and add `tests/app/preservation.test.tsx`.
  - Cover: authorize `redirect_uri` and logout URIs, in-memory tokens, kept data after failed renewal, config-first start with the one error screen, fixture-driven screens, the no-network source guard, `/light` outside the guard, unchanged `config.json` keys and Data_Source interface.
  - Run the full existing suite on UNFIXED code. **EXPECTED OUTCOME**: all PASS.
  - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9_

- [ ] 7. Fix the control room so it signs in, routes and renders

  - [~] 7.1 Make the session safe to run twice and never loop in `src/auth/session.ts`
    - Follow design "Session", items 1 to 7, including the distinct failed-sign-in status (item 5).
    - Change `guardDecision` in place in this file: add the `sign_in_required` decision for the failed-sign-in status only; every other status keeps its decision. Redirect and logout URIs stay unchanged (3.1).
    - _Bug_Condition: isBugCondition(input) where path = "/callback" and the sequence contains a remount_
    - _Expected_Behavior: expectedBehavior(result) from design Properties 2 and 3_
    - _Preservation: Preservation Requirements from design_
    - _Requirements: 1.5, 1.6, 1.8, 2.6, 2.7, 2.8, 2.9, 2.10, 2.18, 3.1, 3.2, 3.3, 3.7_

  - [~] 7.2 Add the history module in `src/app/history.ts`
    - Follow design "Router", items 1 and 2.
    - _Requirements: 1.2, 2.2, 2.6_

  - [~] 7.3 Add the router and `Link` in `src/app/router.tsx`, and the path parser in `src/app/routes.ts`
    - Follow design "Router", items 3 to 6. `routes.ts` gets only the parser; `UNGUARDED_PATHS` stays, so `/light` stays unguarded. The guard decision lives in `src/auth/session.ts` (task 7.1).
    - _Bug_Condition: isBugCondition(input) where path in {"/incidents/:id", "/review", "/light"}_
    - _Expected_Behavior: expectedBehavior(result) from design Property 1_
    - _Requirements: 1.2, 2.2, 2.3, 2.4, 2.5, 3.7_

  - [~] 7.4 Add interim light ports in `src/light/interim-ports.tsx`
    - Follow design "Interim ports", items 1 to 4.
    - _Requirements: 1.4, 2.11, 2.12, 2.13, 2.14, 2.15_

  - [~] 7.5 Add the error and "sign-in required" notice texts in `src/text/ui-text.ts`
    - Follow design "App", item 4, and "Session", item 5.
    - _Requirements: 1.3, 1.8, 2.16, 2.18_

  - [~] 7.6 Update `src/app/Shell.tsx` for `Link` nav and the error boundary slot
    - Follow design "Router", item 4, and "App", item 4. Add no sign-in-required branch; the `renewal_failed` notice stays as it is (control-room-ui 1.7).
    - _Preservation: existing shell tests stay unchanged without a router context_
    - _Requirements: 1.3, 2.4, 2.16, 3.3_

  - [~] 7.7 Make `src/app/App.tsx` route-driven and add `src/app/SignInRequiredScreen.tsx`
    - Follow design "App", items 1 to 5, including item 2a: on `sign_in_required` render the standalone `SignInRequiredScreen` (new file) and nothing else. It shows the text from `src/text/ui-text.ts` (task 7.5) and a button calling `session.signIn()`. It uses no `Shell`, `LiveStateProvider`, Data_Source or light ports, and sits inside the UI-library provider only, like `ConfigErrorScreen`.
    - _Requirements: 1.2, 1.3, 1.4, 1.8, 2.2, 2.6, 2.7, 2.11, 2.16, 2.18, 3.7_

  - [~] 7.8 Add production wiring in `src/app/production-deps.tsx` and reduce `src/main.tsx` to a mount
    - Follow design "Production wiring", items 1 to 3.
    - _Bug_Condition: isBugCondition(input) where entry = production and session is signed_in_
    - _Expected_Behavior: expectedBehavior(result) from design Properties 1 and 5_
    - _Preservation: screens, `src/data/` and `src/config/` untouched_
    - _Requirements: 1.1, 1.7, 2.1, 2.10, 2.12, 2.17, 3.4, 3.5, 3.6, 3.8_

  - [~] 7.9 Pin the dev server port in `vite.config.ts`
    - Follow design "Dev server".
    - _Requirements: 3.9_

  - [~] 7.10 Write the property-based tests
    - **Property 1: Bug Condition** - Path parser round-trips (see design "Property-Based Tests"); also covers Properties 2, 3 and 5
    - Files: `tests/app/routes.property.test.ts`, `tests/auth/session.property.test.ts`, `tests/app/entry.property.test.tsx`. Each property runs at least 100 iterations, like control-room-ui.
    - Path parser: any string gives exactly one route and never throws; an encoded incident id round-trips through the parser (Property 1).
    - Session: any interleaving of `start()` and `dispose()` leaves silent renew running iff the last call was `start()` (Property 3); any number of concurrent `start()` calls exchanges the code once (Property 2).
    - Tier_Wait: any pair of tier waits in `config.json` reaches Overview as `{1, 2}` unchanged (Property 5).
    - _Requirements: 2.2, 2.7, 2.8, 2.9, 2.17_

  - [~] 7.11 Extend the entry test with a reload on `/incidents/:id`
    - **Property 1: Bug Condition** - Reload returns to the same incident
    - In `tests/app/entry.test.tsx`, add a second run: reload on `/incidents/:id`, sign in again, and assert the same incident is shown through `returnTo`. StrictMode stays on.
    - _Requirements: 2.5, 2.6, 2.10_

  - [~] 7.12 Verify bug condition exploration tests now pass
    - **Property 1: Expected Behavior** - Production app renders, routes and signs in once (Properties 1 to 5)
    - **IMPORTANT**: Re-run the SAME tests from tasks 1 to 5, plus the tests from 7.10 and 7.11. Do NOT write new tests.
    - **EXPECTED OUTCOME**: Tests PASS.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 2.10, 2.11, 2.12, 2.13, 2.14, 2.15, 2.16, 2.17, 2.18_

  - [~] 7.13 Verify preservation tests still pass
    - **Property 6: Preservation** - Non-buggy behaviour is unchanged
    - **IMPORTANT**: Re-run the SAME tests from task 6 and the full existing suite, including the redirect and logout URI checks (3.1). Do NOT write new tests.
    - **EXPECTED OUTCOME**: Tests PASS, no regressions.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9_

- [~] 8. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm test` and `npm run typecheck` in `web/`; all pass. Ask the owner if questions arise.
  - _Requirements: 3.9_
