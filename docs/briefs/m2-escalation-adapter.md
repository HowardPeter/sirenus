# Brief: M2 Detection, code side (`escalation-adapter`)

> From Claude Code to Kiro. This is the input for the `escalation-adapter` spec (M2 part). It is a brief, not a spec. Kiro writes the spec; the owner approves it.

## Goal

Turn a CloudWatch alarm state change into exactly one incident event, sign it, and post it to the core. The core accepts it at an ingest endpoint. In M2 that endpoint is a stub: it validates the event, logs one line and returns 202. M3 replaces only the stub's body with the real incident logic (DynamoDB + Step Functions).

Golden path: step 2 (the alarm goes to ALARM → exactly 1 page) and step 7 (the alarm returns to OK → resolve).

## Module

- **Module:** M2 Detection (code side). **Spec:** `escalation-adapter`. M3 gets its own spec, `escalation-engine`.
- **Kiro builds** two Lambda handlers in `services/`, one folder each, tests next to them:

| Folder | Handler string | Bundle |
| --- | --- | --- |
| `services/cloudwatch-adapter/` | `cloudwatch-adapter.handler` | `services/dist/cloudwatch-adapter.mjs` |
| `services/ingest/` | `ingest.handler` | `services/dist/ingest.mjs` |

- Shared code (schema validator, small helpers) may live in one shared folder, e.g. `services/shared/`. That folder holds no handler.
- **Claude Code builds** all Terraform in `infra/core/`. Kiro writes no Terraform. See [Infra (Claude Code, not Kiro)](#infra-claude-code-not-kiro).

### Upstream (for context)

- `infra/demo` will add a composite **page alarm** whose name starts with `sirenus-page-`. It is `sirenus-page-demo-checkout` = (burn short AND burn long) OR p99 latency, all on `POST /checkout`.
- The core's EventBridge rule in `infra/core` matches `source = aws.cloudwatch`, `detail-type = "CloudWatch Alarm State Change"` and `detail.alarmName` with prefix `sirenus-page-`. It targets the adapter. `infra/demo` holds no Terraform reference to the core.
- The rule matches every state change of those alarms, including `INSUFFICIENT_DATA`. The adapter decides what to do with each one.
- The adapter is generic. It works for any metric or composite alarm and never checks the alarm name prefix.

## Contract

The **only** event shape is `contracts/incident-event/v0`. Read `contracts/incident-event/README.md` first.

- **Types:** `import type { IncidentEventV0, OpenIncidentEvent, ResolveIncidentEvent } from "../../contracts/incident-event/v0/types"` (relative path, type-only; there is no workspace package yet). Never redefine the event shape, and never add a field. If a field is missing, ask the owner to change the contract.
- **Runtime validation:** compile `contracts/incident-event/v0/schema.json` with ajv's 2020-12 build (`ajv/dist/2020`) plus `ajv-formats`, exactly as `contracts/incident-event/v0/schema.test.ts` does (same `strict: true, allErrors: true`, same CJS default-export handling). Pin the same versions the contract uses: `ajv@8.17.1`, `ajv-formats@3.0.1`. Import the schema JSON so esbuild inlines it; don't read it from disk at runtime.

### Handler 1: `cloudwatch-adapter`

**Input:** an EventBridge event with `source = "aws.cloudwatch"` and `detail-type = "CloudWatch Alarm State Change"`, from a **metric or a composite** alarm. Both shapes carry the fields used below. Use `@types/aws-lambda` where it fits, but don't rely on it for composite-specific fields.

**Mapping:**

| Input | Output |
| --- | --- |
| `detail.state.value = "ALARM"` (any previous state) | `action: "open"`, `level: 2` |
| `detail.state.value = "OK"` (any previous state) | `action: "resolve"` (no `level`). Per the contract README, a `resolve` for a key with no open incident is a no-op in the core, so the adapter does not filter on `previousState`. Filtering would lose the resolve on ALARM → INSUFFICIENT_DATA → OK and leave the incident open forever. |
| `INSUFFICIENT_DATA`, or any other state value | **no event.** Log one line and return normally. |
| event `id` | `eventId` (stable across redeliveries, so the core can drop repeats) |
| alarm ARN, `resources[0]` | `dedupKey` **and** `source.ref` |
| constant | `source.kind: "cloudwatch-alarm"`, `schemaVersion: "0"` |
| `detail.state.timestamp` | `occurredAt`, normalized to RFC 3339 UTC with `Z` (rule below) |
| `detail.configuration.description`, else `detail.alarmName` | `summary` (rule below) |
| `detail.alarmName`, event `region`, `detail.state.reason` | `details: { alarmName, region, reason }` |

**`occurredAt`:** CloudWatch sends `2026-11-03T08:15:30.123+0000`. The schema rejects that form on purpose. Use the contract's rule, the same one `schema.test.ts` tests:

```ts
new Date(raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).toISOString()
// "2026-11-03T08:15:30.123+0000" -> "2026-11-03T08:15:30.123Z"
```

If `detail.state.timestamp` is missing or doesn't parse, use the event's top-level `time` (normalized the same way) and log a warning. A dropped ALARM means a missed page, so the adapter never drops an event for this reason.

**`summary`:** use the alarm description if present and non-empty after cleaning, otherwise the alarm name, cleaned the same way. Cleaning:

1. Replace control characters, including newlines and tabs, with a space.
2. Remove `<` and `>`.
3. Collapse runs of whitespace into one space and trim.
4. Cut to at most 140 characters (by code point, so a surrogate pair is never split), then trim again.

Use the same rule for `open` and `resolve`.

**`details`:** exactly `{ alarmName, region, reason }`. Trim `reason` to at most 500 characters. Nothing else goes in: no ARNs of other resources, no metric values, no PII. The contract forbids contact data anywhere in the event.

**Validate before sending.** Run the built event through the schema validator. If it fails, that is a bug in the adapter, and a retry won't fix it: log the ajv errors and return without throwing.

**Malformed input** (wrong `source` or `detail-type`, no `resources[0]`, no `detail.state.value`): log and return without throwing. A retry won't fix it either.

**Send:**

- `POST` the JSON to the URL in env `INGEST_URL` (the full URL, including `/v0/incident-events`), with `content-type: application/json`.
- Sign the request with **SigV4**, service `execute-api`. Take the region from the `INGEST_URL` host (`{apiId}.execute-api.{region}.amazonaws.com`), falling back to `AWS_REGION`. Get credentials from the Lambda execution role through the default provider chain. Suggested libraries: `@smithy/signature-v4`, `@aws-crypto/sha256-js`, `@aws-sdk/credential-provider-node`, with global `fetch`. Bundle them; don't rely on the SDK copy in the Lambda runtime.
- Set a request timeout of about 5 s (`AbortSignal.timeout`). A timeout counts as a network error.

| Ingest result | Adapter does |
| --- | --- |
| 2xx | log `incident_event_sent`, return |
| network error, timeout, 5xx | **throw**, so Lambda's async retries apply. `eventId` is stable, so a retry is safe. |
| 4xx | log the status and response body as an error, **don't throw** |

**Logs:** one structured JSON line per invocation (`console.log(JSON.stringify(...))`), for example:

- `{"msg":"incident_event_sent","eventId","action","dedupKey","status"}`
- `{"msg":"alarm_state_ignored","eventId","alarmName","state","previousState"}`
- `{"msg":"incident_event_rejected","eventId","status","body"}` (4xx)

Never log the signed headers or credentials.

**Env:** `INGEST_URL` (required; fail fast at cold start if missing). No other config.

**Design for tests:** keep mapping a pure function, for example `toIncidentEvent(cwEvent) -> IncidentEventV0 | { skip: reason }`. Inject the signer and `fetch` into the sender so tests need no AWS access.

### Handler 2: `ingest` (stub)

**Route:** `POST /v0/incident-events` on the core HTTP API (payload format 2.0). The route uses **IAM auth**, so API Gateway rejects unsigned callers before the handler runs. The handler doesn't check identity itself.

**Behaviour:**

| Request | Response |
| --- | --- |
| Body is not JSON (decode base64 first if `isBase64Encoded`) | `400 {"accepted":false,"errors":[{"message":"body is not valid JSON"}]}` |
| JSON that fails the schema | `400 {"accepted":false,"errors":[...]}`: ajv errors as `{instancePath, keyword, message, params}` |
| Valid event | `202 {"accepted":true,"eventId":"<eventId>"}` |

Responses use `content-type: application/json`.

**Log:** exactly **one** structured JSON line per accepted event, with exactly these keys:

```json
{"msg":"incident_event_received","eventId":"...","action":"open","dedupKey":"...","level":2}
```

`level` is omitted or `null` on `resolve`; the spec picks one and tests it. Don't log `summary` or `details`. A rejected request may log a separate `incident_event_invalid` line, but never `incident_event_received`. `scripts/golden-path` will count `incident_event_received` lines in CloudWatch Logs, so the msg string is part of the interface.

**Not in M2:** no DynamoDB, no Step Functions, no dedup, no ordering guards. M3 replaces the body after validation; the route, auth, status codes and validation stay.

**Env:** none.

### Build

- New package `services/package.json` (ESM, `"type": "module"`, Node 22), with `tsconfig.json` (strict) and Vitest.
- `services/esbuild.config.mjs` mirrors `demo-harness/esbuild.config.mjs`: `bundle: true`, `format: "esm"`, `platform: "node"`, `target: "node22"`, `.mjs` output, same `createRequire` banner (ajv is CommonJS). Entries: `cloudwatch-adapter` and `ingest`, written to `services/dist/`. Nothing external.
- **One command:** `cd services && npm ci && npm run build` produces both files. `dist/` is already in `.gitignore`.
- Scripts: `build`, `test` (`vitest run`), `typecheck` (`tsc --noEmit`).

## Done when

1. **Adapter mapping**: Vitest has one test per row of the mapping table, using fixture events for both a **metric** and a **composite** alarm (`services/cloudwatch-adapter/fixtures/`):
   - ALARM from OK → `open`, `level: 2`
   - ALARM from INSUFFICIENT_DATA → `open`, `level: 2`
   - OK from ALARM → `resolve`, no `level`
   - OK from INSUFFICIENT_DATA → `resolve` (the core treats it as a no-op when nothing is open)
   - INSUFFICIENT_DATA (from OK and from ALARM) → no event, no HTTP call
2. **Field rules** are tested: `eventId` = event `id`; `dedupKey` = `source.ref` = `resources[0]`; `source.kind`; `+0000` timestamp → `Z` (same cases as `schema.test.ts`); fallback to `time`; summary from description, fallback to name, stripping `<` `>`, newline → space, 140-char cut; `details` has exactly `alarmName`, `region`, `reason`, and `reason` is ≤ 500 chars.
3. **Adapter output validates** against `v0/schema.json` in every mapping test. A fixture built from the values of `contracts/incident-event/v0/examples/valid/cloudwatch-open.json` (and `cloudwatch-resolve.json`) produces an event equal to that example on every field except `details`.
4. **Adapter HTTP outcomes**, with an injected fetch: 2xx returns; 5xx throws; network error and timeout throw; 4xx doesn't throw and logs an error. The request is a `POST` to `INGEST_URL` with an `authorization` header from a SigV4 signer for service `execute-api`.
5. **Ingest:** every file in `contracts/incident-event/v0/examples/valid/` → 202 with its `eventId` and exactly one `incident_event_received` line. Every file in `examples/invalid/` → 400 with a non-empty `errors` array and no `incident_event_received` line. Non-JSON and base64 bodies are covered.
6. `npm run build` writes `services/dist/cloudwatch-adapter.mjs` and `services/dist/ingest.mjs`. Both export `handler`. `npm test` and `npm run typecheck` pass.
7. No imports from `demo-harness/` or `infra/`. Nothing in `services/` mentions `sirenus-page-` or the demo app.

## Infra (Claude Code, not Kiro)

Listed so the spec doesn't ask for it. Claude Code adds these to `infra/core/` after Kiro's code lands. The owner applies them.

- Two Lambdas from `services/dist/*.mjs` (Node 22, arm64), each with its own log group and role.
- Core HTTP API, route `POST /v0/incident-events`, authorization `AWS_IAM`, integrated with `ingest`.
- Adapter role: `execute-api:Invoke` on that one route ARN only. The adapter gets `INGEST_URL` as env.
- EventBridge rule (`sirenus-page-` prefix) → adapter. Async invoke config: 2 retries, a bounded max event age, and an SQS on-failure destination so a lost page is visible.
- `infra/outputs/core.json`: `ingest_url`, function names, log group names (for `scripts/golden-path`).

## Out of scope

Incident storage, dedup and ordering guards (M3); Step Functions; level 1 Whisper (LATER); burn-rate numbers in `details` (the owner fixed `details` to three keys); any adapter other than CloudWatch.
