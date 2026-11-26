# Control Room UI Fix Bugfix Design

## Overview

The control room (`web/`) passes all its tests but never gets past sign-in. Input: `docs/briefs/m7-control-room-fix.md`; requirement IDs refer to `bugfix.md` (1.x defect, 2.x expected, 3.x unchanged). Spec `control-room-ui` is not changed; its IDs are cited as `control-room-ui N.N`. Only `web/` changes.

Three causes, one fix each:

- **No wiring.** The production entry passes dependencies that throw, and nothing chooses a screen. Fix: a production wiring module, a small History API router, an error boundary, and interim light ports.
- **Sign-in is not safe to run twice.** `start()` is not idempotent and `dispose()` is not undone by `start()`. React StrictMode exposes both. Fix: make `start()` single-flight and let it restart silent renew.
- **A failed callback can loop.** A callback that ends without a user makes the guard start a new sign-in; with a persistent error and a Cognito SSO cookie this redirects forever. Fix: a failed callback never starts a sign-in by itself; a standalone sign-in-required screen shows a notice and the user chooses (1.8, 2.18).

Decisions that apply to all three:

- **No new dependency.** The router is about one file over `window.history`. Reason: three paths do not justify a library, and the brief asks for none.
- **Screens and the Data_Source seam stay as they are.** Reason: control-room-ui 18.3 and 11.10, and 3.5, 3.6, 3.8. The complete list of changed files, all under `web/` (3.9):
  - Modified: `src/main.tsx`, `src/app/App.tsx`, `src/app/Shell.tsx` (error boundary slot and `Link` in the nav only; the `renewal_failed` notice stays), `src/app/routes.ts` (the path parser only), `src/auth/session.ts` (session changes and the `sign_in_required` decision in `guardDecision`), `src/text/ui-text.ts` (error and sign-in notices), `vite.config.ts`, `tests/support/setup.ts`.
  - New: `src/app/history.ts`, `src/app/router.tsx`, `src/app/SignInRequiredScreen.tsx`, `src/app/production-deps.tsx`, `src/light/interim-ports.tsx`, and the new tests under `tests/`.
  - Untouched: the three screens, `src/data/`, `src/config/`, and everything outside `web/`.
- **StrictMode stays on** (2.10). Reason: it found the bug; turning it off would hide it.

## Glossary

- **Bug_Condition (C)**: the inputs that trigger a defect in 1.1 to 1.7, formalised below.
- **Property (P)**: the behaviour required for those inputs (2.x).
- **Preservation**: the behaviour in 3.x that must not change.
- **Interim ports**: never-throwing stand-ins for the three light ports of spec `virtual-light`, in `web/src/light/`.
- **Production wiring**: the one module that builds `AppDeps` for the real app; `main.tsx` only mounts it.
- **returnTo**: the path stored in the sign-in state and restored after the callback.

## Bug Details

### Bug Condition

The bug shows in four situations: the production entry renders after sign-in; the app mounts, unmounts and mounts again on one session on the callback URL (StrictMode, or any remount); the visitor is on a path that needs routing; or a screen throws while rendering. In each case today's code throws, exchanges the callback twice, or has no screen to show.

**Formal Specification:**
```
FUNCTION isBugCondition(X)
  INPUT: X = (entry, path, mountSequence)
  OUTPUT: boolean

  RETURN (X.entry = production AND X.path is guarded AND session is signed_in)
      OR (X.path = "/callback" AND mountSequence contains a remount)
      OR (X.path IN {"/incidents/:id", "/review", "/light"})
      OR (screen render throws)
END FUNCTION
```

### Examples

- Sign in at `/`: the first render throws "live Data_Source is not wired yet"; the page is blank (1.1).
- Press an incident on Overview: nothing happens, since `onSelect` is not passed (1.2).
- Open `/callback?code=a&state=b` in dev: the second `start()` throws "No matching state found", status becomes `signed_out`, and a new sign-in starts (1.5).
- After the StrictMode remount the token is never renewed (1.6).
- Open `/light`: the light ports throw, so no page appears (1.4).
- Overview with the same config: the countdown has no wait to count against (1.7).
- Edge: `/incidents/%E0%A4%A` has a malformed escape. Expected: Overview, no crash (2.2).

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- The authorize request sends `redirect_uri = <origin>/callback`; sign-out goes to `<origin>/` (3.1).
- Tokens stay in memory; a failed renewal keeps the screen and data (3.2, 3.3).
- `/config.json` is read first and a failure shows the one error screen (3.4).
- Screens never see a token; component tests still use the fixture source (3.5, 3.6).
- `/light` stays outside the guard (3.7); `config.json` keys, the Data_Source interface and event fields are unchanged (3.8); nothing outside `web/` changes (3.9).

**Scope:** every input outside the situations above, including the fixture-driven component tests and the existing session, config, light and state tests.

## Hypothesized Root Cause

1. **Stub entry.** `main.tsx` was a placeholder: no task wired the live source, the heartbeat worker, the screens or a screen renderer. Confirmed by reading the file (1.1, 1.4, 1.7).
2. **No routing layer.** `App` reads `window.location.pathname` on each render and has no state, no `popstate` listener and no navigation. The nav is plain anchors, which reload the page (1.2).
3. **`start()` is not single-flight.** Each call runs `signinCallback`; the library deletes the PKCE state on the first, so the second throws (1.5).
4. **`dispose()` has no counterpart.** `dispose()` stops silent renew and clears the listeners; `start()` never restarts renew (1.6).
5. **Callback exit gaps.** `accept` publishes `signed_in` before the URL is replaced, so the guard can read a stale path (1.5). A failed callback publishes `signed_out`, and the guard answers `signed_out` with an automatic sign-in, which loops with a persistent error and an SSO cookie (1.8).
6. **No error boundary.** A throw in any screen unmounts the React root (1.3).

## Correctness Properties

Property 1: Bug Condition - Production app renders and routes. _For any_ guarded path in the route table with a signed-in session, the production wiring renders the matching screen inside the shell without throwing, and unknown or malformed paths render Overview.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5**

Property 2: Bug Condition - Sign-in runs once and never loops. _For any_ number of overlapping `start()` calls on one callback URL, the code is exchanged once, every caller gets the same result, no sign-in redirect starts while one is pending, and the URL ends on `returnTo`. _For any_ failed callback, no sign-in redirect starts until the user clicks the notice.

**Validates: Requirements 2.6, 2.7, 2.8, 2.10, 2.18**

Property 3: Bug Condition - Renew follows mount. _For any_ sequence of `start()` and `dispose()` calls, silent renew runs exactly when the last call was `start()`.

**Validates: Requirements 2.9**

Property 4: Bug Condition - Light and failures degrade safely. _For any_ call to an interim port or any screen render error, nothing throws out of the app, no blocked-popup notice appears, and `/light` shows the no-data dot without a session.

**Validates: Requirements 2.11, 2.12, 2.13, 2.14, 2.15, 2.16**

Property 5: Bug Condition - Wait times reach Overview. _For any_ pair of tier waits in `config.json`, Overview receives them keyed by tier 1 and 2.

**Validates: Requirements 2.17**

Property 6: Preservation - Unchanged behaviour. _For any_ input outside the bug condition, the fixed app behaves as before: redirect and logout URIs, in-memory tokens, kept data after a failed renewal, config-first start, token-free screens, `/light` outside the guard.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9**

## Fix Implementation

### Changes Required

All paths are under `web/`. File names are decisions; the code lives there.

**Router (`src/app/router.tsx`, `src/app/history.ts`)**

1. **Path state lives in one history module.** It wraps `pushState` and `replaceState`, notifies subscribers on both and on `popstate`, and is read through `useSyncExternalStore`. Reason: `replaceState` fires no event, and the session replaces the URL after the callback, so the router would not see it otherwise (2.6).
2. **The session uses the same module for its default `replaceUrl`.** Reason: one writer of the URL means one place that notifies. The injected `replaceUrl` option stays for tests.
3. **A pure parser maps a path to a route**: overview, incident (id decoded), review, callback, light. It tolerates a trailing slash and sends everything else, including a malformed escape or extra segments, to overview, leaving the address bar as typed. Reason: the brief says unknown paths show Overview (2.2). A pure function can be covered by a property test.
4. **Navigation goes through a `Link` and a `navigate` function from a router context.** The shell nav uses `Link`; it navigates without reload on a plain left click and leaves modified clicks to the browser. Without a router context `Link` stays a plain anchor, so the existing shell tests are unchanged. Reason: 2.4 with minimal test churn.
5. **Overview select pushes `/incidents/<encoded id>`; Incident back pushes `/`** (not `history.back`). Reason: a deep link opened in a new tab has no history to go back to (2.3).
6. **`UNGUARDED_PATHS` stays; `guardDecision` (in `src/auth/session.ts`, imported by `App`) is changed in place and gains one decision, `sign_in_required`, for the failed-sign-in status only.** Every other status keeps the decision it has today, and `/light` stays unguarded. `routes.ts` gains only the path parser. Reason: without it `App` returns nothing for any decision other than "render", so the notice and button of 2.18 would never show; 3.7.

**App (`src/app/App.tsx`)**

1. **`App` reads the path from the router**, not from `window.location` at render. `deps.pathname` stays as the initial path for tests.
2. **On `/callback` the guarded app renders nothing but the session start.** The guard already waits while loading; the data source and shell are not created for that route. Reason: 2.6.
2a. **On `sign_in_required` `App` renders a small standalone screen (`SignInRequiredScreen`) with the "sign-in required" text from `src/text/ui-text.ts` and a button calling `session.signIn()`, and nothing else.** It uses no `Shell`, `LiveStateProvider`, Data_Source or light ports. Reason: `Shell` calls `useDataSource()`, and `ShellWithLevel` needs `useLiveState()`, whose provider also calls `useDataSource()`; that throws without a provider, and the error boundary covers only the screen area, so the tree would crash to a blank page (2.18). The screen stands outside the providers like `ConfigErrorScreen`, inside the UI-library provider only. `Shell` gets no sign-in-required branch; its `renewal_failed` notice stays (control-room-ui 1.7).
3. **`renderScreen` becomes a function of the matched route, the config and `navigate`.** Reason: Overview needs the tier waits from the config (2.17) and the navigate function (2.3).
4. **An error boundary wraps only the screen area inside the shell**, resets when the path changes, and shows one short notice from `src/text/ui-text.ts`. Reason: header, nav and the offline notice must survive a screen crash (2.16). It logs no summary, token or phone number (control-room-ui 19.5).
5. **`/light` renders `renderLightWindow` outside the guard, unchanged.** Production supplies a plain no-data dot built from the interim light component (2.11).

**Session (`src/auth/session.ts`)**

1. **`start()` is single-flight.** While a call runs, later calls return the same promise; the pending reference is cleared when it settles. Reason: the callback exchange must happen once even if React mounts twice (2.8). A later call after settling reads the stored user and does not exchange.
2. **`start()` calls the silent-renew start first, before it checks for or returns the in-flight promise, on every branch.** `dispose()` stops renew. Reason: in StrictMode the second `start()` comes right after `dispose()` and always takes the "return the running promise" branch, so a renew start placed after that branch would never run (2.9). The library start is idempotent, so repeated calls are safe.
3. **`dispose()` no longer clears the listeners.** Subscribers remove themselves. Reason: after a StrictMode remount, clearing would drop the subscriber of the surviving mount.
4. **The URL is replaced before `signed_in` is published.** Reason: the guard must never read a stale `/callback` (2.6, 2.7).
5. **A failed callback (no `code`, no matching state, token exchange error) publishes a distinct failed-sign-in status and replaces the URL with `/`.** The guard answers that status with its own decision, `sign_in_required` (Router item 6), not "sign_in" and not "wait", so no automatic redirect starts and the page is not blank. `App` shows the standalone sign-in-required screen (App item 2a), whose button calls `signIn`. Reason: with a persistent error and a Cognito SSO cookie, an automatic redirect loops forever (1.8, 2.18, 2.7). The notice text lives in `src/text/ui-text.ts`.
6. **`signIn` with no explicit target never uses `/callback` as `returnTo`**; it uses `/`. Reason: a sign-in started from `/callback` would return to `/callback`.
7. **Redirect and logout URIs are not touched** (3.1). No sign-in redirect starts while the status is `loading` (2.7); a test pins it.

**Interim ports (`src/light/interim-ports.tsx`)**

1. **Channel:** `send` does nothing and `onHello` returns an unsubscribe without ever calling the listener (2.13).
2. **Window:** `open` returns not opened and not blocked, so the blocked-popup notice never shows for a light that does not exist (2.14).
3. **Light slot:** a static dot sized and coloured for the Display_State; no motion, no sound (control-room-ui 16.6; 2.15). It looks like the test fake but lives in its own file, because `src/` must not import from `tests/`.
4. **One replacement point:** the production wiring names the ports in a single place, so spec `virtual-light` swaps them there (2.12).

**Production wiring (`src/app/production-deps.tsx`) and `src/main.tsx`**

1. **The wiring module builds `AppDeps`**: the default session, the live source from `data/live` with the config and session, the real heartbeat worker factory, the interim ports, the three screens in a route renderer, and the light-window page. Reason: the entry test must render the real wiring without calling `createRoot` (2.1).
2. **`main.tsx` only mounts `StrictMode` > `App` with that wiring** and holds no logic.
3. **The route renderer passes `{1: tier1WaitSeconds, 2: tier2WaitSeconds}` to Overview** (2.17), and the incident id and back handler to Incident.

**Dev server (`vite.config.ts`)**

- **Port 5173 with `strictPort`.** Reason: Cognito and API CORS allow exactly `http://localhost:5173`; another port should fail at start, not at Cognito. `vitest.config.ts` is separate and unaffected.

**Test setup (`tests/support/setup.ts`)**

- **Restore jsdom storage under Node 26.** Node's built-in `localStorage` and `sessionStorage` shadow jsdom's, and 7 tests fail. The setup installs jsdom's own Storage objects when the built-ins are not jsdom's. Reason: the brief requires the fix in setup, not in `engines` (`node >= 22`) or the npm scripts. It is a test environment issue, not a product bug.
- **The same setup supplies a `Worker` and a `WebSocket` stub** when missing, for the entry test (existing stubs are in `tests/support/jsdom-stubs.ts`).

## Testing Strategy

### Validation Approach

Write the tests that must fail on today's code first, then fix, then confirm the old suite still passes. In `web/`: `npx vitest run`, `npx tsc --noEmit`, `npm run build`. Tests mirror `src/` under `tests/`; fakes stay in `tests/support/`.

### Exploratory Bug Condition Checking

**Goal**: show each defect on unfixed code, and confirm or refute the root causes above.

**Test Cases**:
1. **Entry test (fails today):** render the production wiring with `StrictMode` on, `fetch` mocked for `/config.json`, the token endpoint and the API, `Worker` and `WebSocket` stubs, the URL at `/callback?code=..&state=..` and PKCE state seeded. Scope `openid` makes oidc-client-ts require an id_token, so the mocked token endpoint returns one as a JWT with a `sub` claim, and a `nonce` equal to the stored one when the seeded state has a nonce; without it the test would fail for the wrong reason. Expect Overview on screen, the URL replaced with `returnTo`, no throw, and the interim ports in use (1.1, 1.5, 2.1, 2.10).
2. **Concurrent start (fails today):** two `start()` calls on a fake `UserManager`; expect one `signinCallback` and equal results (1.5).
3. **Dispose then start (fails today):** expect silent renew started again (1.6).
3a. **Failed callback (fails today):** a callback with no matching state; expect no automatic sign-in redirect, the standalone sign-in-required screen with its text and button in the DOM (no shell, no screen, no Data_Source, no blank page), and a click on the button causing exactly one `signinRedirect` (1.8, 2.18).
4. **Router (fails today):** each path renders its screen; `onSelect` and back change the path (1.2).
5. **Screen throw (fails today):** a screen that throws shows the notice inside the shell (1.3).

**Expected Counterexamples**: "live Data_Source is not wired yet" on first render; a second `signinCallback` call; no renew start after `dispose`.

### Fix Checking

**Goal**: for all inputs where the bug condition holds, the fixed app does the expected thing.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) DO
  ASSERT expectedBehavior(fixedApp(X))
END FOR
```

### Preservation Checking

**Goal**: all other inputs behave as before.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT originalApp(X) = fixedApp(X)
END FOR
```

**Test Cases**: the existing web suite passes unchanged (3.9). It covers config load, fixture screens, the 11.10 no-network guard, and the session tests for URIs and in-memory tokens (3.1 to 3.8). With the Node 26 storage fix the 7 shadowed tests pass without `NODE_OPTIONS`.

### Unit Tests

- **Session** (fake `UserManager`, `tests/auth/session.test.ts`): authorize `redirect_uri` is `<origin>/callback`; sign-out goes to `<origin>/`; a callback signs in and replaces the URL with `returnTo`; two concurrent `start()` calls exchange once and end `signed_in`; `dispose()` then `start()` renews again; start → dispose → start while the callback is still pending ⇒ silent renew is running; a failed callback ends on `/` with no automatic sign-in redirect, and the notice button starts one (2.18).
- **Router** (`tests/app/router.test.tsx`): every row of the brief's route table renders its screen; unknown and malformed paths give Overview; the id is decoded; `/light` renders with no session; `onSelect` goes to `/incidents/:id` and back returns to `/`; nav `Link` does not reload; browser back and forward work.
- **Interim ports** (`tests/light/interim-ports.test.tsx`): the behaviours in 2.13 to 2.15 and no blocked notice.
- **Error boundary:** one notice inside the shell; header and nav remain; it resets on navigation.
- **Overview wiring:** `tierWaitSeconds` equals the config values.

### Property-Based Tests

Properties 1, 2, 3 and 5 run at least 100 iterations each, like control-room-ui.

- Path parser: any string gives exactly one route and never throws; an encoded id round-trips (Property 1).
- Any interleaving of `start()` and `dispose()` ends with renew running iff the last call was `start()`; any number of concurrent starts exchanges once (Properties 2, 3).
- Any pair of tier waits reaches Overview unchanged (Property 5).

### Integration Tests

- The entry test above is the integration test, run with `StrictMode` on; a second run reloads on `/incidents/:id` and returns to the same incident through `returnTo` (2.5).
- `npm run build`, `npm test` and `npm run typecheck` pass. The by-hand local and deployed checks (brief "Done when" 3 and 4) stay with the owner.

## Open Questions

None.
