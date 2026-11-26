# Implementation Plan: Control Room UI

## Overview

Build the engine change first, then the pure backend logic, the five Lambdas and the Ack API JWT route in `services/`, then the `web/` app: pure state modules, the Data_Source seam, shell and screens. Property tests sit next to the code they cover. Backend tests live in `services/tests/<handler>/` with fakes in `services/tests/support/`; web tests live in `web/tests/<area>/`. Section names refer to design.md. The Virtual_Light component, the Light_Window and the Light_Channel belong to spec `virtual-light`. Tasks here depend on them only through three thin ports in `web/src/light/` (10.12): the Light_Channel, the light window and the light component slot, with fakes for tests. Shell, Overview and Incident screens (11.2 to 11.4) and their component tests (11.6 to 11.8) depend on 10.12 only; nothing in this spec depends on `virtual-light` code, which later supplies the real implementations.

## Tasks

- [x] 0. Dependencies and scaffold
  - [x] 0.1 Add the context, push and token libraries to `services/package.json`
    - `@aws-sdk/client-cloudwatch`, `@aws-sdk/client-cloudwatch-logs`, `@aws-sdk/client-cloudtrail`, `@aws-sdk/client-apigatewaymanagementapi`, `aws-jwt-verify`; exact versions, `3.1168.0` for the SDK clients, no ranges; esbuild already bundles them
    - _Requirements: 6.2, 7.1, 9.2, 9.3_
  - [x] 0.2 Scaffold `web/` (React, Vite, TypeScript strict, Vitest, Testing Library, fast-check, `oidc-client-ts`, Mantine)
    - Scripts `build`, `test`, `typecheck` as in `services/`; git-ignored `web/public/config.json`; `/light` stays outside the route guard
    - _Requirements: 2.4, 18.3_

- [x] 1. Engine change: incident source and list attributes
  - [x] 1.1 Extend `IncidentItem` in `services/engine/table.ts` and write the three attributes in `services/engine/open.ts`
    - Per "Data Models", Incident item: `source`, `listPk`, `listSk` with the zero-padded epoch ms form; one shared builder for `listSk`; no field added to the Incident_Event
    - _Requirements: 19.1_
  - [x] 1.2 Write property test for list key ordering
    - **Property 6: Text order of `listSk` equals order by (epoch ms, incident id)**
    - File `services/tests/engine/list-key.property.test.ts`
    - **Validates: Requirements 19.1**
  - [x] 1.3 Write unit tests for the open path
    - A new incident holds `source` and both list attributes; the existing M3 open and timeline tests pass unchanged
    - File `services/tests/engine/open-source.test.ts`
    - _Requirements: 19.1, 19.4_

- [x] 2. Shared backend logic and fakes
  - [x] 2.1 Implement the timeline projection and the id check in `services/shared/web-projection.ts`
    - Per "Read API": stored item minus `pk` and `sk`, shared by `web-read` and `ws-push`; incident id format of `escalation-engine` 1.2
    - _Requirements: 4.3, 4.4, 6.9, 9.3_
  - [x] 2.2 Implement the metrics in `services/shared/metrics.ts`
    - Pure, per "Read API": MTTA, MTTR, escalation count, channel, tier, averages
    - _Requirements: 5.2, 5.3, 5.4, 5.5, 5.6_
  - [x] 2.3 Write property test for metrics
    - **Property 1: MTTA, MTTR, escalations, channel and tier follow the definitions; no MTTA without an ack; averages skip absent MTTA**
    - File `services/tests/shared/metrics.property.test.ts`
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6**
  - [x] 2.4 Add fakes in `services/tests/support/`
    - `fake-web-table.ts`, `fake-context-aws.ts` (tags, log groups, Insights, CloudTrail, with injectable failures), `fake-ws-management.ts` (ok, 410, other error)
    - _Requirements: 6.7, 8.1, 9.4, 9.5_

- [x] 3. Read API in `services/web-read/`
  - [x] 3.1 Implement the list reader in `services/web-read/list.ts`
    - Per "Read API", List and Page cap: index query, status filter, 5 page cap, `incomplete` flag; each page is a full DynamoDB page, no per-page `Limit` (3.10)
    - _Requirements: 3.1, 3.2, 3.4, 3.6, 3.8, 3.9, 3.10_
  - [x] 3.2 Write property test for the list
    - **Property 3: Newest-first subset of the status, at most `limit`, at most 5 full index pages (generated page sizes; the fake table receives no per-page `Limit`), no incident without list attributes, `incomplete` exactly when the cap is hit first**
    - File `services/tests/web-read/list.property.test.ts`
    - **Validates: Requirements 3.1, 3.2, 3.4, 3.6, 3.8, 3.9, 3.10**
  - [x] 3.3 Implement the handler in `services/web-read/handler.ts` and `index.ts`
    - Routes of "Routes"; one incident with timeline; review with the stored metrics item of "Metrics store decision"; whitelist fields, `serverTime`, `lightLevel`; new `msg` values from "Log `msg` catalogue"
    - _Requirements: 3.3, 3.5, 3.7, 4.1, 4.2, 4.3, 4.4, 5.1, 5.7, 5.8, 5.9_
  - [x] 3.4 Write property test for request validation
    - **Property 4: A bad status, limit or incident id gives a client error and nothing is read**
    - File `services/tests/web-read/validation.property.test.ts`
    - **Validates: Requirements 3.3, 4.4**
  - [x] 3.5 Write property test for the metrics store
    - **Property 2: A second review reads no timeline of a stored incident, returns equal values, and never stores an open incident**
    - File `services/tests/web-read/metrics-store.property.test.ts`
    - **Validates: Requirements 5.7, 5.8, 5.9**
  - [x] 3.6 Write property test for the reply whitelist and unit tests for the handler
    - **Property 5: No field outside the whitelist in any reply; timeline events equal the stored items minus `pk` and `sk`**
    - Unit tests: unknown incident is 404, `serverTime` present, no phone number, metrics store failure still returns the value
    - Files `services/tests/web-read/whitelist.property.test.ts`, `services/tests/web-read/handler.test.ts`
    - **Validates: Requirements 3.5, 4.1, 4.2, 4.3**

- [x] 4. Context API in `services/web-context/`
  - [x] 4.1 Implement scope and credentials in `services/web-context/scope.ts` and `clients.ts`
    - Per "Context": alarm ARN and tag parsing, own account and region check, reader registry by `source.kind`, the one client factory, the Window
    - _Requirements: 6.1, 6.5, 6.6, 7.5, 8.6_
  - [x] 4.2 Write property test for scope
    - **Property 7: A logs section only for an own-account alarm ARN of a kind with a reader and a matching tag; another account or region gives "other account" and no sections**
    - File `services/tests/web-context/scope.property.test.ts`
    - **Validates: Requirements 6.1, 6.5, 6.6, 7.5**
  - [x] 4.3 Implement the redaction in `services/web-context/redact.ts`
    - Whitelist projection per "Redaction"
    - _Requirements: 7.2, 7.3_
  - [x] 4.4 Write property test for redaction
    - **Property 8: Only permitted fields survive; no source IP, key id, user agent, parameters or ARN**
    - File `services/tests/web-context/redact.property.test.ts`
    - **Validates: Requirements 7.2, 7.3**
  - [x] 4.5 Implement the cache decision in `services/web-context/cache.ts`
    - Per "Cache rules": 30 s open, 7 days closed after the 15 minute margin, 30 s rebuild window, one refresh per 30 s; the Lambda decides freshness
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.7_
  - [x] 4.6 Write property test for the cache
    - **Property 10: Serve and rebuild exactly by the TTL, margin and refresh rules; `fetchedAt` always returned**
    - File `services/tests/web-context/cache.property.test.ts`
    - **Validates: Requirements 8.2, 8.3, 8.4, 8.5, 8.7**
  - [x] 4.7 Implement the readers in `services/web-context/logs-reader.ts` and `cloudtrail-reader.ts`
    - Logs: constant query, 50 groups, 50 lines, fixed poll, 8 s cap, `partial`; CloudTrail: one call, write events, 50 results, `throttled`
    - _Requirements: 6.2, 6.3, 6.4, 7.1, 7.4_
  - [x] 4.8 Implement the handler in `services/web-context/handler.ts` and `index.ts`
    - Order of "Context": validate, read incident, cache, parallel sections, redact, store, reply; section statuses; `refresh`; new `msg` values
    - _Requirements: 6.7, 6.8, 6.9, 7.4, 8.1, 8.5_
  - [x] 4.9 Write property test for section isolation
    - **Property 9: A failure in one section leaves the other with its own status**
    - File `services/tests/web-context/sections.property.test.ts`
    - **Validates: Requirements 6.7, 7.4**
  - [x] 4.10 Write unit tests for the context handler
    - Unknown and malformed id read nothing, poll cap on a fake clock gives `partial`, other account reply, no tag gives no logs section, cache write failure still replies
    - File `services/tests/web-context/handler.test.ts`
    - _Requirements: 6.3, 6.4, 6.5, 6.6, 6.8, 6.9_

- [x] 5. Realtime Lambdas
  - [x] 5.1 Implement `services/ws-authorizer/` handler and `index.ts`
    - Per "Realtime": signature, issuer, `token_use`, client id; the token is never logged
    - _Requirements: 9.2_
  - [x] 5.2 Write unit tests for the authorizer
    - Valid access token allowed; missing, expired, wrong issuer, wrong client and an id token denied
    - File `services/tests/ws-authorizer/handler.test.ts`
    - _Requirements: 9.2_
  - [x] 5.3 Implement `services/ws-connect/` handler and `index.ts`
    - Store the connection with a 2 h expiry on connect, delete on disconnect
    - _Requirements: 9.1_
  - [x] 5.4 Implement `services/ws-push/` handler and `index.ts`
    - One connection query, ordered sends per connection, `410` deletes, other failures logged per connection, `E#` inserts only, 60 s stale drop
    - _Requirements: 9.3, 9.4, 9.5, 9.6_
  - [x] 5.5 Write property test for the push
    - **Property 11: Each ok connection gets each event unchanged and in order; 410 connections are deleted; other failures do not stop the rest**
    - File `services/tests/ws-push/push.property.test.ts`
    - **Validates: Requirements 9.3, 9.4, 9.5**
  - [x] 5.6 Write unit tests for connect and push
    - Connection item and expiry, disconnect deletes, a non-`E#` or non-insert record sends nothing, a failing connection list logs the batch failure
    - Files `services/tests/ws-connect/handler.test.ts`, `services/tests/ws-push/handler.test.ts`
    - _Requirements: 9.1, 9.6_

- [x] 6. Ack API JWT route
  - [x] 6.1 Add the JWT route handling to `services/ack-api/handler.ts` and `ack.ts`
    - Per "Ack": JWT claims present forces `web` and ignores the body channel; the parser accepts the Incident_Id with an optional Tier on that route; the IAM route keeps its parser; log `ack_channel_forced`. Amends `escalation-engine` 5.8 and 5.9 as listed in requirements.
    - _Requirements: 11.2, 11.3, 11.7, 11.8_
  - [x] 6.2 Write property test for channel forcing
    - **Property 12: Any body channel or none gives `web` on the JWT route; the IAM route behaves as before**
    - File `services/tests/ack-api/jwt-route.property.test.ts`
    - **Validates: Requirements 11.3, 11.7, 11.8**
  - [x] 6.3 Write unit tests for the JWT route
    - Body without a channel is not a client error; a second ack gets the existing "already acked" reply; all M3 Ack API tests pass unchanged
    - File `services/tests/ack-api/jwt-route.test.ts`
    - _Requirements: 11.6, 11.7, 11.8_

- [x] 7. Bundles and scans
  - [x] 7.1 Add `web-read`, `web-context`, `ws-connect`, `ws-authorizer` and `ws-push` entries to `services/esbuild.config.mjs`
    - _Requirements: 19.3_
  - [x] 7.2 Update `services/tests/build.test.ts` for the five new bundles
    - Each `.mjs` is in `services/dist/` and exports `handler`
    - _Requirements: 19.3_
  - [x] 7.3 Extend the scans
    - Guard test in `services/tests/guard.test.ts`: only `web-context/clients.ts` creates context AWS clients; no log line holds a token, phone number or `summary`
    - Add the new folders to `services/tests/repo-independence.test.ts` and `services/tests/engine/no-phone-data.scan.test.ts`
    - _Requirements: 8.6, 19.3, 19.5_

- [x] 8. Checkpoint - Ensure build, tests and type check pass in `services/`
  - Run `npm run build`, `npm test` and `npm run typecheck` in `services/`; the new bundles are in `services/dist/`. The M3 tests, including Ack API and open path, still pass. Ask the user if questions arise.

- [x] 9. Web config, auth and Data_Source
  - [x] 9.1 Implement the config loader in `web/src/config/load.ts`
    - Reads `/config.json` before any request; missing or invalid gives the configuration error screen state; both Tier_Wait seconds from config
    - _Requirements: 2.1, 2.2, 2.3, 2.4_
  - [x] 9.2 Implement the session in `web/src/auth/session.ts`
    - Per "Auth": code with PKCE, in-memory tokens, silent renewal, failed renewal keeps screen and data, `cognito:groups` read, route guard
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7_
  - [x] 9.3 Define the Data_Source in `web/src/data/data-source.ts` with the fixture source in `web/src/data/fixture/`
    - Per "Data_Source seam": list, get incident, get context, get review, ack, event subscription, connection status; fixture needs no session
    - _Requirements: 18.1, 18.3_
  - [x] 9.4 Implement the live source in `web/src/data/live/`
    - HTTP calls with the access token, ack on the signed-in route, "already acked" and "not waiting" replies as typed results, errors as typed results with the kept data
    - _Requirements: 1.4, 11.2, 11.5, 11.10, 18.2_
  - [x] 9.5 Implement the socket client and reconnect schedule in `web/src/data/live/socket.ts`
    - Token in the query string, fixed steps 1, 2, 5, 10, 30 s then 30 s, no jitter; refetch on every (re)connect; passes every raw message through the parser of 9.8
    - _Requirements: 10.3, 10.4, 10.5_
  - [x] 9.6 Write property test for the reconnect delay
    - **Property 14: The delay is the fixed step for the attempt count and repeats the last step**
    - File `web/tests/data/reconnect.property.test.ts`
    - **Validates: Requirements 10.4**
  - [x] 9.7 Write unit tests for config and session
    - Missing and invalid config give one error screen and no other request; tokens never written to browser storage; failed renewal keeps the screen; two sessions are independent
    - Files `web/tests/config/load.test.ts`, `web/tests/auth/session.test.ts`
    - _Requirements: 1.2, 1.6, 1.7, 2.2_
  - [x] 9.8 Implement the message parser in `web/src/data/live/parse-message.ts`
    - Per "Realtime", one message parser: a Timeline_Event only for a well-formed `timeline` envelope; any other `kind`, wrong shape or non-JSON text gives nothing, no error and no state change
    - _Requirements: 10.12, 10.13_
  - [x] 9.9 Write property test for the message parser
    - **Property 20: An event only for a well-formed `timeline` envelope; nothing for any other kind, wrong shape or non-JSON text**
    - File `web/tests/data/parse-message.property.test.ts`
    - **Validates: Requirements 10.12, 10.13**
  - [x] 9.10 Write unit tests for the message parser
    - Unknown `kind`, missing `event`, array, `null`, empty and non-JSON text each give nothing and throw nothing; a valid envelope gives its event unchanged
    - File `web/tests/data/parse-message.test.ts`
    - _Requirements: 10.12, 10.13_

- [x] 10. Web state logic
  - [x] 10.1 Implement the timeline store in `web/src/state/incident-store.ts`
    - Per "Realtime", Apply by `seq`: drop held `seq`, gap triggers refetch, merge not replace, unknown incident refetches the list, `closed` moves the incident between lists, level 0 `light_set` counts as a Level
    - _Requirements: 10.1, 10.2, 10.6, 10.8, 10.9, 10.10, 10.11_
  - [x] 10.2 Write property test for apply by `seq`
    - **Property 13: Duplicated, reordered or lost events give the events by `seq` without duplicates; a refetch exactly when a `seq` above held maximum plus one arrives**
    - File `web/tests/state/incident-store.property.test.ts`
    - **Validates: Requirements 10.1, 10.2**
  - [x] 10.3 Write property test for closing and level 0
    - **Property 19: `closed` moves the incident from open to closed list; current Level, `data-level` and Display_State are recomputed with level 0 counted as a Level**
    - File `web/tests/state/closing.property.test.ts`
    - **Validates: Requirements 10.8, 10.9, 10.10, 10.11**
  - [x] 10.4 Implement the Display_State function in `web/src/light/display-state.ts`
    - Pure, order of checks per "Levels, light and countdown"; also the current Level and the per-incident Level
    - _Requirements: 13.1, 13.7, 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.7, 17.8, 17.9_
  - [x] 10.5 Write property test for the Display_State
    - **Property 15: no-data before first load, then offline when the socket is down, then the highest level; level 0 only when no incident is open; no-data when open incidents have no level**
    - File `web/tests/light/display-state.property.test.ts`
    - **Validates: Requirements 17.1, 17.2, 17.3, 17.5, 17.8, 17.9**
  - [x] 10.6 Implement the countdown in `web/src/state/countdown.ts`
    - Server time offset from `serverTime`, never below zero
    - _Requirements: 13.4, 13.5_
  - [x] 10.7 Write property test for the countdown
    - **Property 16: Wait minus elapsed corrected time, never below zero**
    - File `web/tests/state/countdown.property.test.ts`
    - **Validates: Requirements 13.4, 13.5**
  - [x] 10.8 Implement the Ack button rule in `web/src/state/ack-rule.ts`
    - Follows the timeline, not the HTTP reply
    - _Requirements: 11.1, 11.4, 11.11_
  - [x] 10.9 Write property test for the Ack button rule
    - **Property 17: The button shows exactly when the incident is open and has no `acked` event**
    - File `web/tests/state/ack-rule.property.test.ts`
    - **Validates: Requirements 11.1, 11.4, 11.11**
  - [x] 10.10 Implement the light sender in `web/src/light/light-sender.ts` with the Worker timer in `web/src/light/heartbeat.worker.ts`
    - Sends on Display_State change, Timeline_Event, Socket change and Hello, every 5 s from the Worker; depends only on `LightChannelPort` of 10.12 and builds no channel of its own; the Worker is created through an injectable factory so tests can pass a fake
    - _Requirements: 20.1, 20.2, 20.3, 20.6, 20.7, 20.8, 20.9_
  - [x] 10.11 Write property test for the light sender
    - **Property 18: A State_Message per change, per Hello, per Timeline_Event and per Socket state change, holding the current state and `sentAt` only**
    - File `web/tests/light/light-sender.property.test.ts`, using the fake port of 10.12
    - **Validates: Requirements 20.1, 20.2, 20.3, 20.7, 20.8, 20.9**
  - [x] 10.12 Define the ports in `web/src/light/ports.ts` with fakes in `web/tests/support/fake-light-ports.ts`
    - Per "Levels, light and countdown", three thin ports: `LightChannelPort` (send a State_Message, receive a Hello_Message), the light-window port (open the Light_Window, report a blocked popup) and the light component slot (props: Display_State and size 24 to 32 px), the slot provided through React context like the Data_Source
    - The fakes record sends, emit Hello and simulate a blocked popup; the fake slot is a static coloured dot with no motion that exposes the Display_State it received, so tests can find it; spec `virtual-light` later supplies the real implementations
    - _Requirements: 13.2, 14.2, 17.6, 20.1, 20.3, 20.4, 20.5, 20.6_
  - [x] 10.13 Write unit tests for the heartbeat with a fake Worker
    - Ticks come from the fake Worker and each sends a State_Message every 5 s; a main-thread timer sends none; no tick has random timing
    - File `web/tests/light/heartbeat.test.ts`
    - _Requirements: 20.2, 20.9_

- [x] 11. Web screens
  - [x] 11.1 Create the text file and level styles
    - `web/src/text/ui-text.ts` with Vietnamese labels, dialog text and one status template per Timeline_Event type; one stylesheet with one variable set per Level
    - _Requirements: 16.1, 16.2, 16.4, 16.5, 16.6_
  - [x] 11.2 Implement the shell in `web/src/app/`
    - Root `data-level`, side panels hidden at Level 3, header with the "Mở đèn ảo" button (opens the Light_Window through the light-window port of 10.12 and shows the blocked-popup notice when the port reports a block), demo badge and once-per-session dialog, offline and sign-in-needed notices, config error screen
    - Wire the light slot provider of 10.12 in the app shell, next to the Data_Source provider; screens take the inline light only from the slot in context and import no Virtual_Light component
    - _Requirements: 1.7, 2.2, 10.5, 12.1, 12.2, 12.3, 16.1, 16.3, 20.4, 20.5_
  - [x] 11.3 Implement the Overview in `web/src/screens/overview/`
    - Health, current Level, inline light (24 to 32 px, rendered through the light slot from context), countdown, open and closed lists, incomplete notice, error state with retry
    - _Requirements: 10.7, 13.1, 13.2, 13.3, 13.4, 13.5, 13.6, 13.7, 13.8_
  - [x] 11.4 Implement the Incident screen in `web/src/screens/incident/`
    - Header, inline light (24 to 32 px, rendered through the light slot from context), live timeline with status lines, Ack button and calm notices, log panel only when `logs` exists, CloudTrail list with the lag note, section statuses, refresh, collapsed `details`, no remediation control
    - _Requirements: 10.7, 11.1, 11.4, 11.5, 11.9, 11.10, 14.1, 14.2, 14.3, 14.4, 14.5, 14.6, 14.7, 14.8_
  - [x] 11.5 Implement the Review screen in `web/src/screens/review/`
    - Metrics list, averages above, "no ack", one empty Autopsy slot and one empty drill label column
    - _Requirements: 15.1, 15.2, 15.3, 15.4_
  - [x] 11.6 Write component tests for the shell
    - Uses the fake ports of 10.12. Dialog shown once per session for group `demo` and never otherwise, badge, "Mở đèn ảo" opens the window and shows the notice when blocked (fake light-window port), `data-level` and hidden side panels at Level 3, offline notice, config error screen
    - File `web/tests/app/shell.test.tsx`
    - _Requirements: 2.2, 10.5, 12.1, 12.2, 12.3, 16.3, 20.4, 20.5_
  - [x] 11.7 Write component tests for the Overview with the fixture source
    - Uses the fake light slot of 10.12; the inline light is found by its exposed Display_State. Open and closed lists, countdown at zero waits, incomplete notice, incident without level shown as no data, error state keeps data
    - File `web/tests/screens/overview.test.tsx`
    - _Requirements: 10.7, 13.2, 13.3, 13.5, 13.7, 13.8_
  - [x] 11.8 Write component tests for the Incident screen
    - Uses the fake light slot of 10.12; the inline light is found by its exposed Display_State (that incident's level only). Log panel hidden without `logs`, section error shown beside the other sections, Ack button rules, "already acked" notice with and without a time, "not waiting" notice, context requested once and again on refresh, no remediation control
    - File `web/tests/screens/incident.test.tsx`
    - _Requirements: 11.4, 11.5, 11.9, 11.10, 14.2, 14.3, 14.4, 14.6, 14.8, 17.6_
  - [x] 11.9 Write component tests for the Review screen
    - Averages, "no ack", empty slot and column
    - File `web/tests/screens/review.test.tsx`
    - _Requirements: 15.1, 15.2, 15.3, 15.4_
  - [x] 11.10 Write tests for the Data_Source seam and the web independence
    - The screens render with the fixture source and no Cognito session; no screen file imports `fetch`, a socket or `demo-harness/`
    - File `web/tests/data/seam.test.ts`
    - _Requirements: 18.1, 18.3, 19.2, 19.3_

- [x] 12. Final checkpoint - Ensure build, tests and type check pass in `services/` and `web/`
  - Run `npm run build`, `npm test` and `npm run typecheck` in `services/` and in `web/`; `web/dist/` is static and the new bundles are in `services/dist/`. The by-hand deployed checks 4 and 5 of `docs/briefs/m7-control-room.md` "Done when" are for the owner. Ask the user if questions arise.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["0.1", "0.2", "1.1", "2.1", "2.2", "2.4"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.3", "3.1", "4.1", "4.3", "4.5", "5.1", "5.3", "6.1", "9.1", "9.3", "9.8", "10.1", "10.4", "10.6", "10.8", "10.12", "11.1"] },
    { "id": 2, "tasks": ["3.2", "3.3", "4.2", "4.4", "4.6", "4.7", "5.2", "5.4", "6.2", "6.3", "9.2", "9.5", "9.9", "9.10", "10.2", "10.3", "10.5", "10.7", "10.9", "10.10"] },
    { "id": 3, "tasks": ["3.4", "3.5", "3.6", "4.8", "5.5", "5.6", "9.4", "9.6", "9.7", "10.11", "10.13", "11.2", "11.3", "11.4", "11.5"] },
    { "id": 4, "tasks": ["4.9", "4.10", "7.1", "11.6", "11.7", "11.8", "11.9", "11.10"] },
    { "id": 5, "tasks": ["7.2", "7.3"] }
  ]
}
```
