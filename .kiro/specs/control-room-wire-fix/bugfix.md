# Bugfix Requirements Document

## Introduction

The web and the deployed `web-read` and `web-context` handlers disagree on the JSON they exchange. The Review screen throws on its first render, the Incident screen would show "Invalid Date" on every log and CloudTrail line, and `details` never reaches the web. Unit tests pass because the web fixture is built from the web's own types. Source: `docs/briefs/m7-control-room-wire-fix.md`. This spec fixes `web/`, `services/engine/` and `services/web-read/`. The requirements of `control-room-ui` and `escalation-engine` are not edited; they are cited by ID, and this spec amends these by ID for `details` (B4): `escalation-engine` 1.6 and its design Data Models "Incident item"; `control-room-ui` 3.5, 19.1 and P5. The Timeline_Event shape, the WebSocket envelope and the handler replies stay as they are, except `details` in the one-incident reply.

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN the Review reply arrives THEN the system reads `items[]` but `web-read` sends `incidents[]`, so the Review screen throws on its first render
1.2 WHEN the Review reply carries metrics THEN the system reads flat seconds fields but `web-read` sends a nested `metrics` object in milliseconds, `null` when absent
1.3 WHEN the Review reply carries averages THEN the system reads `averageMttaSeconds` and `averageMttrSeconds` but `web-read` sends `averages` in milliseconds, `null` when none
1.4 WHEN a Context reply has log lines or CloudTrail events THEN the system reads `at` but `web-context` sends `time`, so every line shows "Invalid Date"
1.5 WHEN a Context reply arrives THEN the system reads `fetchedAt` as a string and `window.from` and `window.to`, but `web-context` sends `fetchedAt` as epoch milliseconds and `window.start` and `window.end`
1.6 WHEN a reply has the wrong shape THEN the live source casts it without checking and the screen throws during render, which the error boundary shows as the screen error notice
1.7 WHEN an incident opens with an Incident_Event that carries `details` THEN the engine does not store `details` on the incident item
1.8 WHEN the one-incident reply is built THEN the `web-read` whitelist has no `details`, so the collapsed `details` panel (control-room-ui 14.7) never appears
1.9 WHEN `details` is large THEN the engine would store it in full, and it would be copied into the by-time index and every stream record, so list pages hold few incidents
1.10 WHEN the one-incident reply carries a `details` that is not a plain object (array, string or null) THEN the system casts it and the `details` panel can throw during render

### Expected Behavior (Correct)

2.1 WHEN the Review reply arrives THEN the system SHALL map `incidents[]` to the screen-facing list and render the Review screen without throwing
2.2 WHEN the Review reply carries metrics THEN the system SHALL convert milliseconds to seconds, flatten `metrics`, and leave MTTA, MTTR and the other metrics absent where the wire value is `null`
2.3 WHEN the Review reply carries averages THEN the system SHALL convert them to seconds, and leave them absent when the wire value is `null`
2.4 WHEN a Context reply has log lines or CloudTrail events THEN the system SHALL map `time` to a valid `at`, and keep an unknown CloudTrail time (empty string) from showing "Invalid Date"
2.5 WHEN a Context reply arrives THEN the system SHALL map `fetchedAt` to an ISO string and `window.start` and `window.end` to `from` and `to`
2.6 WHEN a Context reply has no logs section THEN the system SHALL leave `logs` absent (control-room-ui 14.4)
2.7 WHEN a reply has the wrong shape (missing list, wrong value type, non-JSON body) THEN the system SHALL return a `server` DataError, never throw, so the screen shows its error state with retry and keeps the data it shows (control-room-ui 10.7)
2.8 WHEN an incident opens with an Incident_Event that carries `details` THEN the engine SHALL store `details` as received on the incident item, and store none when the event has none
2.9 WHEN `details` is past the budget THEN the engine SHALL store no `details`, log a new `msg` for it, and open the incident anyway
2.10 WHEN the one-incident reply is built THEN `web-read` SHALL include `details` when the incident has it, and the list reply SHALL NOT include it
2.11 WHEN an incident has no `details` (opened before this fix) THEN the web SHALL keep the `details` panel hidden
2.12 WHEN a resolve Incident_Event carries `details` THEN the engine SHALL NOT store it, so the incident shows the opening `details` only
2.13 WHEN a handler reply changes a field name, a unit or a type THEN a checked-in golden reply file SHALL differ from the handler output and from the web mapping result, so the change fails a test on either side
2.14 WHEN the one-incident reply carries a `details` that is not a plain object (array, string or null) THEN the system SHALL drop it (field absent, panel hidden per control-room-ui 14.7) and SHALL NOT return a `server` DataError

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a screen renders THEN the system SHALL CONTINUE TO use the Data_Source interface, the screen-facing types and the fixture data unchanged (control-room-ui 18.3)
3.2 WHEN the network is used THEN the system SHALL CONTINUE TO talk to it only in `web/src/data/live/` (control-room-ui 18.1, 18.2 and its design "Data_Source seam")
3.3 WHEN a read fails THEN the system SHALL CONTINUE TO keep the data already shown and offer retry (control-room-ui 10.7)
3.4 WHEN a timeline event arrives over the WebSocket THEN the system SHALL CONTINUE TO use the envelope `{ kind: "timeline", event }` and the Timeline_Event shape unchanged
3.5 WHEN an ack is sent THEN the system SHALL CONTINUE TO map the ack reply as it does today
3.6 WHEN a handler replies THEN the system SHALL CONTINUE TO send the same routes, fields and existing log `msg` values, except `details` in the one-incident reply and the one new `msg` of 2.9
3.7 WHEN an incident opens THEN the engine SHALL CONTINUE TO never read or branch on `details` (display only)
3.8 WHEN the `config.json` keys are used THEN the system SHALL CONTINUE TO be unchanged
3.9 WHEN the fix is applied THEN the system SHALL CONTINUE TO change nothing in `infra/` or `contracts/`, and all existing `web/` and `services/` tests still pass
