# Bugfix Requirements Document

## Introduction

The control room (`web/`) passes all its tests but never gets past sign-in. The production entry is a stub, there is no router, and sign-in breaks under React StrictMode. M7 is blocked until it works. Source: `docs/briefs/m7-control-room-fix.md`. This spec changes only `web/`; the requirements of spec `control-room-ui` stay as they are and are cited by ID. The Cognito callback URL (`/callback`) is already registered, so the web keeps `CALLBACK_PATH = "/callback"` and signs out to `${origin}/`.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the app renders after sign-in THEN the system throws because the production entry passes dependencies that throw ("not wired yet") and no screen renderer, and React shows a blank page
1.2 WHEN the user is signed in THEN the system has no router, so no screen is chosen by path, no incident has a URL, and Overview selection and Incident back go nowhere
1.3 WHEN a screen throws while rendering THEN the system shows a blank page
1.4 WHEN the user opens `/light` THEN the system has no page for it, because the light ports throw
1.5 WHEN React StrictMode mounts, unmounts and remounts the app on the callback URL THEN the system exchanges the callback twice, the second exchange fails with "No matching state found", the session becomes signed out, and a new sign-in starts while the first is running (this can loop)
1.6 WHEN the app is disposed and started again THEN the system does not restart silent renew, so the token is not renewed after the remount
1.7 WHEN Overview is shown THEN the system does not pass the per-tier wait times from `config.json`, so the ack countdown has no wait to count against
1.8 WHEN a sign-in callback fails (no matching state, token exchange error, or no code) THEN the guard starts a new sign-in automatically, which with a Cognito SSO cookie and a persistent failure causes an endless redirect loop

### Expected Behavior (Correct)

2.1 WHEN the app renders after sign-in THEN the system SHALL use the real live data source, the heartbeat worker and the three screens, and render without throwing
2.2 WHEN the user is signed in THEN the system SHALL route by path without a page reload: `/` and any unknown path show Overview, `/incidents/:id` shows Incident (id URL-decoded), `/review` shows Review, and browser back and forward work
2.3 WHEN the user selects an incident on Overview THEN the system SHALL navigate to `/incidents/:id`, and WHEN the user presses back on Incident THEN the system SHALL return to `/`
2.4 WHEN the user uses the header navigation THEN the system SHALL navigate to the matching path without a page reload
2.5 WHEN the page is reloaded on `/incidents/:id` THEN the system SHALL sign in again and return to the same incident through `returnTo`
2.6 WHEN the path is `/callback` THEN the system SHALL render only the callback handling, finish sign-in once, and replace the URL with `returnTo`
2.7 WHEN `start()` is pending THEN the system SHALL NOT start a new sign-in redirect
2.8 WHEN `start()` is called while a previous call is running THEN the system SHALL return the same pending result and exchange the callback once
2.9 WHEN the app is started after `dispose()` THEN the system SHALL run silent renew again
2.10 WHEN the app runs under React StrictMode THEN the system SHALL sign in successfully, and StrictMode stays on
2.18 WHEN a sign-in callback fails (no matching state, token exchange error, or no code) THEN the system SHALL NOT start a new sign-in automatically, SHALL show a standalone sign-in-required screen with a short notice and a sign-in button (no shell and no Data_Source, like the configuration error screen), and SHALL start a sign-in only when the user clicks it
2.11 WHEN the user opens `/light` THEN the system SHALL render a plain "no data" dot, with no session required
2.12 WHEN the real light ports are not yet available THEN the system SHALL use interim ports in `web/src/light/` that never throw and are replaced at one place in `main.tsx`
2.13 WHEN the interim channel is used THEN the system SHALL make `send` do nothing and never fire `onHello`
2.14 WHEN the interim window is asked to open THEN the system SHALL return `{ opened: false, blocked: false }`, so no blocked-popup notice appears
2.15 WHEN the interim light slot renders THEN the system SHALL show a static coloured dot of the given size for the Display_State, with no sound and no animation (control-room-ui 16.6)
2.16 WHEN a screen throws while rendering THEN the system SHALL show one short error notice inside the shell
2.17 WHEN Overview renders THEN the system SHALL pass `tierWaitSeconds` as `{ 1: tier1WaitSeconds, 2: tier2WaitSeconds }` from `config.json`

### Unchanged Behavior (Regression Prevention)

3.1 WHEN the user signs in THEN the system SHALL CONTINUE TO send `redirect_uri = ${origin}/callback` and sign out to `${origin}/`
3.2 WHEN tokens are held THEN the system SHALL CONTINUE TO keep them in memory only (control-room-ui 1.2)
3.3 WHEN silent renewal fails THEN the system SHALL CONTINUE TO keep the screen and its data (control-room-ui 1.7)
3.4 WHEN the app starts THEN the system SHALL CONTINUE TO read `/config.json` first and show the one error screen if it fails (control-room-ui 2.1, 2.2)
3.5 WHEN a screen renders THEN the system SHALL CONTINUE TO never see a token and to render with the fixture data source (control-room-ui 18.3)
3.6 WHEN any screen file is inspected THEN the system SHALL CONTINUE TO contain no `fetch`, socket or token, and only `web/src/data/live/` talks to the network (control-room-ui 11.10)
3.7 WHEN `/light` is opened THEN the system SHALL CONTINUE TO sit outside the sign-in guard
3.8 WHEN the `config.json` keys, the Data_Source interface or the incident and Timeline_Event fields are used THEN the system SHALL CONTINUE TO be unchanged
3.9 WHEN the fix is applied THEN the system SHALL CONTINUE TO change nothing outside `web/`, and all existing web tests still pass
