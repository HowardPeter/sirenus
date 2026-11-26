# Design Document

## Overview

Module M7 Control room. A static React app (`web/`) reads everything through five new Lambdas in `services/` and a WebSocket. The browser never calls DynamoDB, CloudWatch or CloudTrail. Input is `docs/briefs/m7-control-room.md`. Drawing the light, the Light_Window and the Light_Channel (including its message format) belong to spec `virtual-light` and are only referenced. Event fields come from `contracts/incident-event/v0`; the Timeline_Event shape is in `escalation-engine` design "Proposed Timeline_Event shape"; `lightLevel` is from `beacon-firmware`. None is restated.

Guiding decisions:

- **The table is the only source of truth; the browser is a cache of it.** Every screen can be rebuilt from two reads (open list, one incident). Reason: pushes can be lost (stream age limit, sleeping tab), so correctness must not depend on them (10.1 to 10.3).
- **One shared state, no per-user state in the backend.** Nothing is stored per user or per session. Reason: the demo account is used on many devices at once (1.6, 12.1).
- **AWS access for context sits in one function.** Reason: the OSS build uses its own account only; a later multi-account build swaps that one function (8.6).
- **Fear is data.** Level, countdown and light derive from the timeline and the config. No random timing anywhere, including reconnect (10.4, 17.7).

## Architecture

```mermaid
flowchart LR
  B[Browser: web/] -->|JWT| R[web-read] --> T[(core table + by-time)]
  B -->|JWT| C[web-context] --> X[CloudWatch tags, Logs Insights, CloudTrail]
  C --> W[(web table: CTX#, MET#)]
  R --> W
  B -->|JWT| A[ack-api] --> T
  B <-->|wss token| WS[ws-authorizer, ws-connect] --> W
  T -->|stream: E# inserts| P[ws-push] --> W
  P -->|PostToConnection| B
```

### Lambda catalogue (folder `services/<name>/`, bundle `services/dist/<name>.mjs`)

| Function | Trigger | Job |
| --- | --- | --- |
| `web-read` | HTTP API, JWT | list incidents, one incident with timeline, review metrics |
| `web-context` | HTTP API, JWT | logs and CloudTrail for one incident, cached |
| `ws-connect` | WebSocket `$connect`, `$disconnect` | store and delete the connection |
| `ws-authorizer` | WebSocket `$connect` authorizer | verify the access token |
| `ws-push` | table stream, `E#` inserts only | send each new Timeline_Event to every connection |
| `ack-api` | existing IAM route and new JWT route | web ack (changed) |

Shared code: `services/shared/` (logging, validation) and `services/engine/` (table access, incident id format). Pure logic is split from handlers so tests need no AWS: metrics, window, ARN and tag parsing, redaction, cache decision, timeline projection. None imports `demo-harness/` or `infra/demo/` (19.3).

### Routes

| Route | Function | Notes |
| --- | --- | --- |
| `GET /v0/incidents?status=&limit=` | `web-read` | `status` is `open` or `closed`, `limit` 1 to 50, default 20 |
| `GET /v0/incidents/{id}` | `web-read` | incident plus timeline |
| `GET /v0/review?limit=` | `web-read` | default 20, max 50 |
| `GET /v0/incidents/{id}/context?refresh=1` | `web-context` | `refresh` is optional |
| `POST /v0/web/acks` | `ack-api` | body: incident id, optional tier |

### Configuration catalogue

| Name | Used by | Meaning |
| --- | --- | --- |
| `TABLE_NAME` | web-read, web-context, ack-api | core table (existing name) |
| `INDEX_NAME` | web-read | the list index, `by-time` |
| `WEB_TABLE_NAME` | web-read, web-context, ws-connect, ws-push | web table |
| `CONTEXT_WINDOW_MINUTES` | web-context | minutes before `occurredAt`, default 15 |
| `WS_ENDPOINT` | ws-push | WebSocket management endpoint |
| `USER_POOL_ID`, `USER_POOL_CLIENT_ID` | ws-authorizer | token checks |

The context poll cap (8 s), cache TTLs (30 s, 7 days), connection TTL (2 h) and the page limits are product behaviour fixed by requirements 5, 6, 8 and 9. They are constants in one file per function, not environment values. Reason: nothing varies by account, so no infra variable is needed.

`config.json` keys, read by the web at start (2.1): `region`, `apiUrl`, `wsUrl`, `userPoolId`, `userPoolClientId`, `cognitoDomain`, `tier1WaitSeconds`, `tier2WaitSeconds`. A missing or invalid key is one configuration error screen (2.2).

## Components and Interfaces

### Auth (1.1 to 1.7)

- **Library:** `oidc-client-ts` with an in-memory user store; only the transient PKCE state sits in `sessionStorage`. Reason: tokens must not touch storage (1.2), and a reload then signs in again through the Cognito session cookie without a prompt.
- **Renewal:** the refresh token renews the access token shortly before expiry. A failed renewal keeps the screen and data, shows a notice, and sends the user to sign in only on their choice (1.7).
- **Route guard and Data_Source hold the session.** Screens never see a token (18.3). `/light` is outside the guard, as the Light_Window of `virtual-light` requires.
- **Demo group:** read from `cognito:groups` in the access token. The dialog is remembered in `sessionStorage` per browser session (12.1).

### Read API: `web-read` (3.x, 4.x, 5.x)

- **List.** Query the `by-time` index on the single list partition, newest first, page by page, filter `status` in the Lambda and keep reading pages until `limit`, the end or the page cap (3.6). One partition is fine for one shared state. Incidents without list attributes are never indexed (3.4).
- **Page cap: 5 index pages per request (3.8).** Reason: the open list is usually much shorter than `limit`, so "fill `limit`" would scan the whole history on every poll. When the cap is hit before `limit` or the end, the reply carries the `incomplete` flag (3.9) and the Overview shows the notice that the list may be incomplete (13.8). The flag is absent otherwise. The review read pages the same way (5.1).
- **Page size: each page is a full DynamoDB page, with no per-page `Limit` below that (3.10).** Reason: a small page would burn the 5-page cap on a few items, so 5 full pages cover thousands of incidents and `incomplete` is raised only in unusual cases (3.8, 3.9, 3.10).
- **Response fields are a whitelist:** incident id, `status`, `level`, `summary`, `occurredAt`, `source`, `lightLevel`. The wait token, the ack record and the roster never leave (3.5, 3.7). The list and one-incident replies also carry `serverTime` in epoch ms, and the list reply may carry `incomplete`. Reason: the countdown needs the server clock, and `Date` is not readable cross-origin (13.4).
- **Timeline events** are returned as stored minus `pk` and `sk`, through one projection function shared with `ws-push`. Reason: REST and push then cannot differ (4.3, 9.3).
- **One incident** is one GetItem plus one Query on prefix `E#`, in `seq` order. A bad id format is a client error before any read (4.4).
- **Review metrics** are pure functions of the timeline. MTTA and MTTR use `sourceOccurredAt` of `opened` and `closed`, and the `at` of the first `acked` (5.2 to 5.5). Averages cover the returned page (5.6).
- **Metrics store decision (5.9).** Metrics of a closed incident are stored as one item `MET#<incidentId>` in the web table the first time they are computed, and read back with one batch read per review. Reasons: a closed timeline never changes, so the item never goes stale; the store is shared by all Lambda containers, so ten devices cost one set of timeline reads; and the closed transaction of the finished M3 and M6 code stays untouched. The item expires after 30 days. Two containers computing the same value both write it; the write is idempotent, so no lock. An open incident is never stored (5.7).
- **Review reads timelines only for incidents without a stored item** and only inside the returned N (5.8).

### Context: `web-context` (6.x, 7.x, 8.x)

- **Order.** Validate the id, read the incident, decide from the cache, build the sections in parallel, redact, store, return. A missing incident is not found before any AWS call (6.8, 6.9).
- **Window** is from `CONTEXT_WINDOW_MINUTES` before `occurredAt` to the `sourceOccurredAt` of the `closed` event, or now while open. The closed event is the last item of the timeline, so one backward Query with limit 1 finds it.
- **Credentials seam.** One function takes the account and region from the ARN in `source.ref` and returns the Lambda's own clients, or refuses with "other account" (own account from the function's own ARN). No other module creates a CloudWatch, Logs or CloudTrail client (6.6, 8.6).
- **Reader per `source.kind`** behind one small interface and one registry. Only `cloudwatch-alarm` has a reader. A kind with none, or a `source.ref` that is not an alarm ARN, gives no logs section and CloudTrail only (6.5, 7.5).
- **Logs reader.** Read the tag `sirenus:logs` of the alarm, find log groups by that prefix (cap 50), run one constant Logs Insights query over the Window, and poll with a fixed interval until done or 8 s. Reason for the constant: no request input may reach a query string (6.3). An unfinished query returns its lines with status `partial` and is stopped (6.4).
- **CloudTrail reader.** One `LookupEvents` call for write events, 50 results, no pagination. Reason: one call per build keeps the 2 calls per second account limit safe. Throttling gives status `throttled` for that section only (7.4).
- **Redaction is a whitelist projection, not a delete list.** The output is built from the permitted fields (time, event name, source, resource names, short actor), so a field added by AWS later cannot leak (7.2, 7.3). The actor is the role or user name taken from the identity, never the ARN.
- **Section status values.** Logs: `ok`, `partial`, `error`; CloudTrail: `ok`, `throttled`, `error`. A section fails alone (6.7, 7.4). An other-account incident returns `skipped: "other_account"` and no sections (6.6). The reply also carries `fetchedAt`, `window`, `incidentId`.
- **Cache rules (8.x).** One item `CTX#<incidentId>` in the web table holds the redacted reply and `fetchedAt`. The Lambda decides freshness itself and never trusts the table TTL, which can lag by hours. Open: fresh for 30 s. Closed: fresh for 7 days only if `fetchedAt` is at least 15 minutes after the close time (8.3); otherwise it is fresh for 30 s and then rebuilt (8.7), and a rebuild made after the margin is kept 7 days. The 15 minute margin is a code constant, not config. Reason: CloudTrail can lag several minutes, so a reply built right after the close may miss events and must not be frozen for 7 days (8.2, 8.3, 8.7). A refresh request rebuilds only if the stored reply is older than 30 s, which gives at most one bypass per 30 s per incident without extra state (8.4). Every reply returns its `fetchedAt` (8.5).
- **No lock.** Two cold requests in the same instant may both build; the later write wins. Accepted: it costs one extra set of calls, and a lock would add a failure mode.

### Realtime (9.x, 10.x)

- **WebSocket envelope:** one JSON message `{ "kind": "timeline", "event": <Timeline_Event as stored> }`. No other kind exists. The browser sends nothing.
- **One message parser** turns a raw Socket message into a Timeline_Event or nothing. It ignores any `kind` other than `timeline`, any wrong-shape envelope and any non-JSON text, with no error shown and no state change (10.12, 10.13). Reason: forward compatibility with new kinds, and bad input must never crash the live view.
- **`ws-authorizer`** verifies signature, issuer, `token_use = access` and the client id with `aws-jwt-verify`; anything else is denied (9.2). The token comes in the query string because browsers cannot set headers. It is never logged. Expiry affects the next connect, not the open socket.
- **`ws-connect`** writes item `pk = CONN`, `sk = <connection id>` with `expiresAt` now + 2 h, and deletes it on disconnect (9.1).
- **`ws-push`** lists connections with one Query, then sends each event of the batch to each connection. Order inside one connection is the stream order; connections run concurrently. `410 Gone` deletes the connection; any other failure is logged for that connection only (9.4, 9.5). Reason for broadcast: one shared state and a few dozen tabs at most.
- **Apply by `seq`.** Each incident holds its events keyed by `seq`. A held `seq` is dropped (10.1). A `seq` above held maximum plus one triggers a refetch of that incident and the open list (10.2). A refetch result is merged by `seq`, never replaced, so an event that arrives during the refetch is not lost. An event of an unknown incident refetches the open list (10.6).
- **`closed` event.** The incident is marked closed and removed from the open list (10.8), added to the closed list (10.9), and the current Level, `data-level` and Display_State are recomputed at once (10.10). Reason: the light must go green on the event, not on the next poll.
- **`light_set` level 0 on an open incident** is taken as that incident's Level and triggers the same recomputation (10.11). Reason: level 0 is a real level, not "no data", so it must not be skipped as empty.
- **Reconnect.** On every (re)connect the web refetches the open list and every incident on screen (10.3). Delays are the fixed steps 1, 2, 5, 10 and 30 s, then 30 s again, with no jitter (10.4). While down, the web shows the notice and keeps its data (10.5, 10.7).
- **Why no jitter:** drills must be repeatable, and at a few dozen tabs a reconnect storm is not a risk.

### Ack (11.x)

- **Same Lambda, second route.** `ack-api` forces `channel = web` when API Gateway attached JWT claims to the request, and ignores any channel in the body; that field cannot be sent by a caller on the IAM route. The IAM route keeps today's parser and behaviour (11.3, 11.7, 11.8). It logs `ack_channel_forced`.
- **First ack wins.** The conditional transaction of `escalation-engine` 5.7 decides; the loser gets the existing "already acked" reply. The web then refetches and shows a calm notice with the time of `acked` from the timeline, because the reply carries no time (11.5, 11.9). A "not waiting" reply is a neutral notice plus refetch (11.10).
- **The button follows the timeline, not the HTTP reply.** It shows while the incident is open and has no `acked` event, including after `unacknowledged` (11.1, 11.4, 11.11).

### Data_Source seam (18.x)

One Data_Source is provided to the screens by a React context. It offers: list, get incident, get context, get review, ack, an event subscription and a connection status. `web/src/data/live` is the only implementation that uses `fetch`, the Socket and the session; `web/src/data/fixture` is a static source for component tests. Screens import neither. M8 "Try demo" would add a third source; nothing is built for it here (18.2, 18.3).

### Levels, light and countdown (13.x, 16.x, 17.x, 20.x)

- **Current Level** is the highest known Level over open incidents, 0 when none is open (13.1). `data-level` on the root follows it and keeps its last value while offline. Reason: layout must not jump on a socket blip; the light, not the layout, says "offline".
- **Level of one incident:** the `lightLevel` of its `light_set` with the highest `seq` received; before any, the `lightLevel` of the list item; with neither it has no level and counts as no data (17.4, 17.5, 13.7).
- **Display_State computation (one pure function, `web/src/light/display-state`).** Order of checks: list never loaded gives no-data, even when the socket is down (17.1, 17.8); otherwise socket down gives offline (17.2); otherwise highest level, or level 0 when none is open (17.3). When open incidents exist but none has a level, the state is no-data, never level 0, so the light cannot show a false green (17.9, 13.7). An incident without a level is left out of the current Level (13.1, 13.7).
- **Sending (20.x).** One sender in the Control_Room tab uses the Light_Channel message format of `virtual-light`. It sends on every Display_State change (20.1), on every Timeline_Event received (20.7), on every Socket state change (20.8), and answers a Hello_Message at once with the current state (20.3). Every tab computes the same shared state, so the newest `sentAt` wins in the window. The message carries the display state and `sentAt` only (20.6).
- **Three thin ports to `virtual-light`, in `web/src/light/` (13.2, 14.2, 17.6, 20.1 to 20.5).** The control room depends on spec `virtual-light` only through a Light_Channel port (send a State_Message, receive a Hello_Message), a light-window port (open the Light_Window, and report a blocked popup so the blocked-popup notice shows) and a light component slot in `web/src/light/ports.ts` (props: a Display_State and a size of 24 to 32 px). The slot is provided through React context, the same way as the Data_Source. This spec ships fakes of all three for its tests; spec `virtual-light` supplies the real implementations. The fake slot is a static coloured dot with no motion that exposes the Display_State it received, so tests can find it. Reason: `virtual-light` has no code yet, so the sender, the header button, the shell, the Overview and the Incident screen must build and be tested on their own.
- **Heartbeat (20.2, 20.9).** The 5 s tick comes from a dedicated Web Worker timer, not a main-thread timer; tests use a fake Worker. Reason: browsers throttle main-thread timers in background tabs much harder than worker timers, and the Light_Window treats silence as lost contact. Residual risk: a browser may still delay worker timers in a long-hidden tab; the silence limit is requirements open question 2.
- **Inline light** in Overview and Incident renders the light component slot at 24 to 32 px, never a direct import of the Virtual_Light component (13.2, 14.2). The Incident screen uses the same function with that incident's level only (17.6).
- **Light window button** calls the light-window port and shows the blocked-popup notice when the port reports a blocked popup (20.4, 20.5).
- **Countdown (13.4, 13.5).** Remaining seconds = Tier_Wait of the tier minus the time since the latest `call_requested.at`, where "now" is the browser clock plus the offset to `serverTime` of the latest reply. It never goes below zero and waits for the `escalated` event.
- **Overview loads the timelines of open incidents** (a handful at most), so ack state, countdown and level come from one source and update by push.
- **Status line and text:** all Vietnamese labels, dialog text and one status template per Timeline_Event type live in `web/src/text/ui-text.ts` (16.4, 16.5). CSS variables per level are in one stylesheet; only color, layout and the status line differ per level (16.1 to 16.3). No sound, no motion other than the light (16.6).

### Screens (13.x to 15.x)

- **Component library: Mantine** (owner decision), for its dialog, notice and table parts; the stack allows one library.
- **Overview:** health, current Level, inline light, ack countdown, open incidents, last 5 closed ones; selecting one opens it (13.3, 13.6). A notice shows when the open list is incomplete (13.8).
- **Incident:** header, inline light, live timeline, Ack button, log panel only when `logs` is present, CloudTrail list with the lag note, `details` collapsed. Context is requested once on open and again only on refresh (14.3). Each section shows its own status (14.6). No runbook or stop control (14.8).
- **Review:** list with MTTA, MTTR, escalations, channel; averages on top; "no ack" when none; one empty slot for Autopsy and one empty column for a drill label (15.x).
- **Errors:** a failed read or section shows a retry action and keeps the data already shown (10.7).

## Data Models

**Incident item** (core table, `escalation-engine` Data Models): three new attributes written by the open path in `services/engine/open.ts` (19.1).

| Attribute | Value | Reason |
| --- | --- | --- |
| `source` | `{ kind, ref }` from the opening event | web-context needs them; nothing in M3 reads them |
| `listPk` | the constant `INCIDENT` | one list partition |
| `listSk` | `occurredAt` as zero-padded epoch ms, `#`, incident id | RFC 3339 strings with different fractions do not sort as text; the id breaks ties |

The index is `by-time` (hash `listPk`, range `listSk`, all attributes projected). Only incident items carry the keys, so it holds incidents only. The table also gets a stream with new images; `ws-push` reads inserts of `E#` items only, so incident updates never invoke it (9.6).

**Web table** (`WEB_TABLE_NAME`, keys `pk`, `sk`, TTL attribute `expiresAt`):

| Item | `pk` | `sk` | Holds | `expiresAt` |
| --- | --- | --- | --- | --- |
| Connection | `CONN` | connection id | nothing else | now + 2 h |
| Context cache | `CTX#<incidentId>` | `CTX` | redacted reply, `fetchedAt` | 30 s open, 7 days closed |
| Metrics | `MET#<incidentId>` | `MET` | MTTA, MTTR, escalations, channel, tier | now + 30 days |

The web table is separate from the core table so the core rule "only `EVT#` items expire" holds and the web side never touches incidents.

### Log `msg` catalogue

All `escalation-engine`, `beacon-firmware` and adapter values stay. New values carry `incidentId` where one exists, never the key `level`, and never a token, phone number or `summary` (19.4, 19.5).

| `msg` | Severity | When |
| --- | --- | --- |
| `web_request_rejected` | warn | client error; carries `reason` code only |
| `web_read_failed`, `context_failed` | error | unexpected failure; carries the step name |
| `context_served` | log | carries `source` of the reply: `cache`, `built`, `refreshed`, and the section statuses |
| `context_section_failed` | warn | carries `section` and a status code |
| `context_other_account` | warn | context refused for another account or region |
| `metrics_store_failed` | warn | the metrics item could not be written; the reply is still returned |
| `ack_channel_forced` | log | JWT route replaced the body channel |
| `ws_connected`, `ws_disconnected` | log | connection stored or removed |
| `ws_connection_failed` | error | the connection item could not be written or deleted; carries `step` |
| `ws_denied` | warn | authorizer denied; carries `reason` code only |
| `ws_push_sent` | log | carries the number of connections and events |
| `ws_push_gone` | log | a connection was deleted after 410 |
| `ws_push_failed` | warn | one connection failed; carries its status code |
| `ws_push_batch_failed` | error | the batch could not start (for example the connection list failed) |

## Correctness Properties

A property is a statement that holds for all valid inputs; each one below is checked by a generated test. Tags and counts are in Testing Strategy.

- P1: for any closed timeline, MTTA, MTTR, escalation count, channel and tier follow the definitions, MTTA is absent without an `acked`, and the averages skip absent MTTA (5.2 to 5.6)
- P2: for any set of closed incidents, a second review reads no timeline of an incident whose metrics are stored, returns equal values, and never stores an open incident (5.7 to 5.9)
- P3: for any incidents, status, limit and page size, the list is the newest-first subset of that status, at most `limit` long, from at most 5 full index pages, without incidents lacking list attributes, and flagged incomplete exactly when the cap is hit before `limit` or the end (3.1, 3.2, 3.4, 3.6, 3.8, 3.9, 3.10)
- P4: for any status, limit or incident id outside the allowed forms, the answer is a client error and nothing is read (3.3, 4.4, 6.9)
- P5: for any list or one-incident reply, no field outside the whitelist appears, and timeline events equal the stored items minus `pk` and `sk` (3.5, 4.3, 9.3)
- P6: for any `listSk` pair, text order equals order by (epoch ms, incident id) (19.1)
- P7: for any `source.ref`, kind, tag and own account and region, the context has a logs section only for an own-account alarm ARN of a kind with a reader and a matching tag, else none; another account or region gives "other account" and no sections (6.1, 6.5, 6.6, 7.5)
- P8: for any CloudTrail event with arbitrary extra fields, the output holds only the permitted fields and no source IP, key id, user agent, parameters or ARN (7.2, 7.3)
- P9: for any failure injected into one section, the other section is still returned with its own status (6.7, 7.4)
- P10: for any sequence of requests with times, status and refresh flags, the context cache serves and rebuilds exactly by the 30 s, 7 day, 15-minutes-after-close and one-refresh-per-30 s rules and returns `fetchedAt` (8.2 to 8.5, 8.7)
- P11: for any set of connections with outcomes ok, 410 or other error, each ok connection gets each event unchanged and in order, each 410 connection is deleted, and other failures do not stop the rest (9.3 to 9.5)
- P12: for any body channel or none, a JWT-route ack records `web`, and an IAM-route ack behaves as before (11.3, 11.7, 11.8)
- P13: for any duplication, reordering or loss of delivered events, the held timeline is the events by `seq` without duplicates, and a refetch is requested exactly when a `seq` above held maximum plus one arrives (10.1, 10.2)
- P14: for any attempt count, the reconnect delay is the fixed step for that count and repeats the last step (10.4)
- P15: for any load flag, socket flag and incident levels, the Display_State is no-data before first load, then offline when the socket is down, then the highest level, level 0 only when no incident is open, and no-data when open incidents have no level (17.1 to 17.3, 17.5, 17.8, 17.9)
- P16: for any wait, call time, offset and now, the countdown is the wait minus elapsed corrected time, never below zero (13.4, 13.5)
- P17: for any timeline and status, the Ack button shows exactly when the incident is open and has no `acked` event (11.1, 11.4, 11.11)
- P18: for any sequence of Display_State changes and Hello_Messages, a State_Message is sent per change and per Hello with the current state, and it holds the state and `sentAt` only; a State_Message is also sent per Timeline_Event and per Socket state change (20.1 to 20.3, 20.7 to 20.9)
- P19: for any open and closed incidents and any `closed` or level 0 `light_set` event, the incident leaves the open list and enters the closed list on `closed`, and the current Level, `data-level` and Display_State are recomputed from the remaining open incidents, with level 0 counted as a Level (10.8 to 10.11)
- P20: for any Socket message, the parser yields an event only for a well-formed `timeline` envelope, and yields nothing and changes no state for any other kind, wrong shape or non-JSON text (10.12, 10.13)

## Error Handling

- **Client errors** (bad status, limit, id) are 400 with a reason code; unknown incident is 404; nothing is read first for a bad id.
- **Unexpected Lambda errors** are 500 and one error line naming the step. Handlers never log tokens, phone numbers or `summary`.
- **Metrics store failure** does not fail the review: the value is returned and recomputed next time.
- **Cache write failure** does not fail the context reply.
- **Push failure** never blocks other connections; a stale batch is dropped after 60 s, because the web refetches on gaps.
- **Web:** an error keeps shown data and offers retry (10.7); a lost session keeps the screen (1.7); a bad config stops at one error screen (2.2).

## Testing Strategy

- **Property tests** (Vitest + fast-check, at least 100 runs each), one per P1 to P20, tagged `Feature: control-room-ui, Property <n>`. Services run against a fake table and fake AWS clients; web logic runs on the pure modules.
- **Unit tests:** the light sender against the fake Light_Channel and light-window ports (the light slot is covered by the component tests below), the heartbeat against a fake Worker, handlers with mocked clients (status codes, section statuses, poll cap with a fake clock), ack-api route detection, authorizer with good and bad tokens, `open.ts` writing the three attributes with M3 tests unchanged.
- **Component tests** (Vitest + Testing Library) with the fixture Data_Source and the fake light slot (the inline light is found by its exposed Display_State): three screens, hidden log panel, Ack rules and the calm notice, shared-use dialog, offline notice, config error screen. UI rendering uses no property tests.
- **Guard test:** only the client factory file creates context AWS clients; no log line holds a forbidden value (8.6, 19.5).
- **By hand, deployed:** the checks in the brief "Done when" 4 and 5, including the three-device and CloudTrail-cache check.

## Open questions

None.
