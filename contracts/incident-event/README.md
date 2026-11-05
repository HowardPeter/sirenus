# contracts/incident-event

> **Status: v0 draft, proposed by Claude Code for owner review.** Not merged yet.

This is the event an **alert-source adapter** sends **into** the Sirenus core. It is the plugin boundary: the core never reads CloudWatch (or any other source) payloads directly. A new alert source is a new adapter that emits this event.

- `open`: the source went into an alerting state. The core opens an incident, or raises the level of the one already open for the same `dedupKey`.
- `resolve`: the source went back to normal. The core closes the open incident, turns the light green and stops escalation.

Timeline events (called, escalated, acked, closed) are **not** part of this contract. See [Open questions](#open-questions).

## Files

| Path | What |
| --- | --- |
| `v0/schema.json` | JSON Schema, draft 2020-12. The source of truth. |
| `v0/types.ts` | TypeScript types generated from the schema. Never edit by hand. |
| `v0/examples/valid/*.json` | Events that must validate. |
| `v0/examples/invalid/*.json` | Events that must fail. Each breaks exactly one rule, named in the file name. |
| `v0/schema.test.ts` | Vitest: valid pass, invalid fail on their named rule, CloudWatch timestamp normalization, no PII fields. |
| `scripts/gen-types.mjs` | Regenerates `types.ts`. |

## Fields

Every field below sits in a strict envelope (`additionalProperties: false`, including `source`). The only open object is `details`.

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `schemaVersion` | `"0"` | yes | Contract major version. Always `"0"` in the `v0/` folder. |
| `eventId` | string, 1–128 printable ASCII, no spaces | yes | Unique per source event and **stable across redeliveries** of that event, so the core can drop duplicates. CloudWatch adapter: the EventBridge event `id`. |
| `action` | `"open"` \| `"resolve"` | yes | Open or raise vs. close. |
| `level` | `1` \| `2` | on `open` only | Severity the source asks for. **Forbidden on `resolve`.** See [Levels](#levels). |
| `dedupKey` | string, 1–512 printable ASCII | yes | Identifies the thing that alarms. At most one open incident per key. The core treats it as opaque. CloudWatch adapter: the alarm ARN. |
| `source.kind` | string, `^[a-z][a-z0-9-]{1,63}$` | yes | Adapter kind. Known: `cloudwatch-alarm`, `manual`. A pattern rather than an enum, so a new adapter needs no schema change. |
| `source.ref` | string, 1–2048 printable ASCII | yes | Source-native reference to the alerting thing. CloudWatch: the alarm ARN. |
| `summary` | string, 1–140 chars, one line, no `<` `>` | yes | Plain English that The Operator reads aloud and the UI shows. No SSML or markup: the core wraps and escapes it. |
| `occurredAt` | RFC 3339, UTC, must end in `Z` | yes | When the **source changed state**, not when the adapter ran. Start point for MTTA and MTTR. |
| `details` | object, any shape | no | Source-specific detail, **display only**. The core must never branch on it. Keep it small (a few KB): Step Functions and EventBridge payloads are capped at 256 KB, and the whole event has to fit. |

The core assigns incident IDs, so the event never carries one.

### No PII, ever

The event has no field for phone numbers, people's names, emails or on-call contact data, and no adapter may put any into `summary` or `details`. **The core resolves the roster itself** (DynamoDB roster plus SSM). A test fails if the schema gains a property name that looks like contact data.

## Levels

"Level" always means **severity 0–3** from the Levels table. "Tier" means the on-call position (primary, secondary). Don't mix them.

| Level | Who sets it | Via this contract |
| --- | --- | --- |
| 0 Quiet | the core, when an incident closes | expressed by `action: "resolve"`; `level` is forbidden there |
| 1 Whisper | adapter | `open` with `level: 1`. **LATER**: allowed by the schema, but no adapter sends it in the MVP. |
| 2 Awake | adapter | `open` with `level: 2`. Pages the primary tier. |
| 3 Lost control | **the core only**, on ack timeout (escalation) | never; the schema rejects `3` |

Rules for `open` on a `dedupKey` that already has an open incident:

- A **higher** level **raises** the incident (1 → 2 starts paging).
- The **same or a lower** level changes nothing. Only `resolve` lowers an incident (to 0, closed).

**Intended semantics of level 1 (LATER, not built):** a source sees trouble building (burn rate rising) but below the page threshold. The core opens an incident at level 1: yellow slow-breathing light, yellow UI accent, **no call**. If the same `dedupKey` later sends `level: 2`, the incident is raised and paging starts.

**Open, decide when Whisper is built:** where MTTA starts for an incident that opened at level 1. MTTA should probably start at the raise to level 2 (the page), not the first open; otherwise time spent quietly at Whisper, when nobody was asked to ack, counts against the responder. MTTR may still start at the first open.

**MVP:** the CloudWatch adapter sends `level: 2` only, from the composite page alarm.

## Dedup and ordering

- At most one open incident per `dedupKey`. The core enforces it with a conditional write.
- After an incident closes, the same `dedupKey` can open a new one.
- `resolve` for a key with no open incident is a no-op.
- EventBridge doesn't guarantee order, so the core guards both directions with `occurredAt`:
  - **Late resolve:** ignore a `resolve` whose `occurredAt` is earlier than the open incident's start.
  - **Late open (zombie guard):** an `open` can arrive after the `resolve` that followed it. With no incident open, the core would open a zombie that never closes. Rule: the core records the last `resolve` `occurredAt` per `dedupKey`, and ignores any `open` whose `occurredAt` is earlier than that.
- Duplicate deliveries share an `eventId`, and the core may drop repeats.
- Drills carry no marker in the event. The drill engine matches incidents to a run by `dedupKey` plus its own run window.

## CloudWatch adapter mapping (M2)

| CloudWatch (EventBridge "CloudWatch Alarm State Change") | Incident event |
| --- | --- |
| `detail.state.value = ALARM` | `action: "open"`, `level: 2` |
| `detail.state.value = OK` | `action: "resolve"` |
| `detail.state.value = INSUFFICIENT_DATA` | **send nothing** |
| event `id` | `eventId` |
| alarm ARN (`resources[0]`) | `dedupKey` and `source.ref` |
| alarm description, or else the alarm name | `summary` (trimmed to one line, ≤ 140 chars) |
| `detail.state.timestamp` | `occurredAt`, **normalized to UTC `Z`** (see below) |
| alarm name, type, previous state, reason, region | `details` (optional) |

**Timestamp normalization is required.** CloudWatch sends e.g. `2026-11-03T08:15:30.123+0000`: a numeric offset with no colon and no `Z`. The schema rejects it, on purpose. Convert it before emitting:

```ts
const occurredAt = new Date(raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).toISOString();
// "2026-11-03T08:15:30.123+0000" -> "2026-11-03T08:15:30.123Z"
```

`v0/schema.test.ts` checks this conversion and that the raw form fails.

If burn-rate numbers are needed on screen, put them in `details`. The contract has no burn-rate field.

## Example

```json
{
  "schemaVersion": "0",
  "eventId": "6a7e8d4f-3b1c-4e2a-9f0d-1c2b3a4d5e6f",
  "action": "open",
  "level": 2,
  "dedupKey": "arn:aws:cloudwatch:us-east-1:111122223333:alarm:sirenus-dev-target-page",
  "source": {
    "kind": "cloudwatch-alarm",
    "ref": "arn:aws:cloudwatch:us-east-1:111122223333:alarm:sirenus-dev-target-page"
  },
  "summary": "Target API is burning its error budget in both windows.",
  "occurredAt": "2026-11-03T08:15:30.123Z",
  "details": { "alarmName": "sirenus-dev-target-page", "state": "ALARM" }
}
```

More examples are in `v0/examples/valid/`.

## Using the types

```ts
import type { IncidentEventV0, OpenIncidentEvent } from "../../contracts/incident-event/v0/types";

function handle(e: IncidentEventV0) {
  if (e.action === "open") {
    // e is OpenIncidentEvent here, so e.level is 1 | 2
  }
}
```

Validate at runtime with `v0/schema.json` and ajv's 2020-12 build (`ajv/dist/2020`) plus `ajv-formats`. Code that crosses the core ↔ adapter seam uses these types; never redefine the shape locally.

## Regenerating types and running tests

```bash
cd contracts/incident-event
npm install
npm run gen        # writes v0/types.ts from v0/schema.json; commit the result
npm run gen:check  # CI: fails if v0/types.ts is missing or stale
npm test           # vitest
```

## Versioning

- **Before merge:** while the v0 PR is open, `v0/` is edited in place.
- **After merge, a breaking change means a new major folder** (`v1/` with its own schema, examples, types and `schemaVersion: "1"`). `v0/` stays as it is until nobody emits it.
- **Breaking** includes adding *any* field, even an optional one: the envelope is strict, so an old consumer would reject the new event. Removing, renaming, tightening or changing the meaning of a field is breaking too. A change that only touches `description` text is not.
- **Both agents must be told** about every contract change: Kiro (services, web, mcp, demo-harness adapters) and Claude Code (golden-path script, infra). Note it in the PR and in the next brief.
- The owner approves every change to `contracts/`.

## Open questions

1. **Timeline events contract.** Agreed in principle: a separate `contracts/timeline-event`, drafted after the M3 `escalation-engine` spec. The UI status-line templates, the WebSocket feed, the golden-path checks and MCP `get_timeline` all read timeline events across module boundaries.
2. **Package wiring.** There's no root workspace yet, so consumers import by relative path. Revisit when `services/` gets a `package.json`.
