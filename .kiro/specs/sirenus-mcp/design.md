# Design Document

## Overview

A stdio MCP server in `mcp/`, started with `npx tsx mcp/src/index.ts`. It is a client of the deployed core: signed HTTP to ingest and ack, DynamoDB reads for the incident and timeline. Nothing imports from it and it imports only the generated event types from `contracts/incident-event/v0/types.ts`.

## Architecture

```text
Kiro -- stdio --> index.ts (SDK server, zod inputs)
                    |-> config.ts   core.json (lazy, per call)
                    |-> signer.ts   SigV4 execute-api, default credential chain
                    |-> events.ts   open / resolve events
                    |-> table.ts    lock item, incident item, E# query, redaction
                    |-> tools.ts    four handlers, dependencies injected
```

Decisions:

- **Config is read on each tool call, not at startup.** The server must start and list tools without the file; a missing key then becomes a tool error naming it (1.3, 1.4).
- **Handlers take injected dependencies** (fetch, DynamoDB client, signer, sleep, clock, id source). Tests mock them, no test calls AWS (the brief's Tests section).
- **Signer copies the pattern of `services/shared/signer.ts`**, not an import, so `mcp/` stays standalone. Region comes from the execute-api host, else `region` in `core.json`.
- **Level range is 1 or 2.** The contract allows only these; level 3 is set by the core on escalation. The brief's 1-3 yields to the contract. Summary is capped at 140 characters and markup characters are rejected, as in the schema (2.1).
- **Fresh `runId` per `trigger_incident` call** (random UUID) gives a new `dedupKey`, so a test never joins an existing incident (2.3).
- **Polling the lock item with a consistent read** because ingest answers 202 before the incident exists (2.4). 1 s poll step, 10 s cap.
- **Ack retry mirrors `scripts/golden-path.sh` `ack()`**: `call_requested` is written before the wait token is stored, so an early ack gets 409 (4.2).
- **Redaction is by attribute name** (`phone`, `token`, case-insensitive) on the incident item and on every event, so `waitToken` never leaves the server (3.3). Output is built from the stored items, never from request headers (5.2).
- **Errors are tool results with `isError`**, with a stable JSON shape `{ error, ... }`. Handlers never throw to the SDK.
- **`call_mode = real` is checked before any request** and needs `confirmRealCall: true` (2.7).

## Components and Interfaces

| Tool | Input | Output |
| --- | --- | --- |
| `trigger_incident` | `level`, `summary`, `confirmRealCall` | `incidentId`, `dedupKey`, `httpStatus` |
| `get_timeline` | `incidentId` | `incident`, `events` |
| `ack_incident` | `incidentId`, `channel` | ack API body, `httpStatus` |
| `resolve_incident` | `dedupKey` | `httpStatus` |

Env vars: `SIRENUS_OUTPUTS` (path to the outputs file, default `infra/outputs/core.json` found from the repo root).

## Data Models

No new stored data. The server reads the existing table items: the `KEY#<dedupKey>` / `STATE` lock, the `<id>` / `INCIDENT` item and `E#` events. Their shapes are owned by `services/engine/`, so the server passes them through and reads only `openIncidentId` and `seq`.

## Error Handling

- Missing file or key: error naming it (1.3). Invalid input: zod error from the SDK, no AWS call (1.5).
- Non-202 from ingest or resolve: error with status and body (2.5, 4.4). Credentials unavailable: error with a constant message.
- Lock poll timeout: error with the `dedupKey`, so Kiro can resolve it (2.6).

## Correctness Properties

### Property 1: In `real` call mode, no request is sent without `confirmRealCall`.

**Validates: Requirements 2.7**

### Property 2: Every event sent passes the `incident-event` v0 schema.

**Validates: Requirements 2.1, 2.3, 4.3**

### Property 3: No output contains an attribute whose name has `phone` or `token`.

**Validates: Requirements 3.3, 5.2**

### Property 4: Timeline events are returned in `seq` order.

**Validates: Requirements 3.1**

### Property 5: An ack request is retried at most 5 times.

**Validates: Requirements 4.2**

### Property 6: A request without a signature is never sent.

**Validates: Requirements 5.1**

## Testing Strategy

Vitest unit tests with a mocked `fetch` and `aws-sdk-client-mock` for DynamoDB. Events are validated against the contract schema file. Config and redaction are tested directly. A live check against the dev core is run by Kiro in chat and saved to `live-check.md`.
