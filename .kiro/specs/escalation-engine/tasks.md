# Implementation Plan: Escalation Engine

## Overview

Build `services/engine/` first (table, timeline, roster, light effect, open and resolve), then wire it into the ingest `accept` seam, then add the handlers, the state machine and the bundles. Property tests use the in-memory table model from task 1.2. Section names refer to design.md.

## Tasks

- [x] 1. Engine foundation
  - [x] 1.1 Create table access and configuration reader in `services/engine/`
    - Add `@aws-sdk/client-dynamodb` 3.1168.0, `@aws-sdk/lib-dynamodb` 3.1168.0 and `@aws-sdk/client-sfn` 3.1168.0 to `services/package.json` dependencies, exact versions, no ranges
    - Only `EVT#` items carry `expiresAt` (write time + 30 days), per "Data Models" decisions
    - Item key helpers and the item set from "Data Models"; `TABLE_NAME`, `STATE_MACHINE_ARN` and Tier_Wait reading from "Configuration"
    - Wait validation rejects missing or non-positive-integer values
    - _Requirements: 1.5, 4.6, 4.7_
  - [x] 1.2 Build the in-memory table model in `services/tests/support/`
    - Transactions, conditions, conflict injection and fault injection, as in "Correctness Properties"
    - _Requirements: 7.1, 7.7_
  - [x] 1.3 Implement the timeline writer in `services/engine/`
    - Per "Timeline writer": counter, event item and step marker in one transaction, bounded fixed-delay retry, idempotent on marker
    - Event shape from "Proposed Timeline_Event shape"
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.6, 7.7_
  - [x] 1.4 Write property test for the timeline writer
    - **Property 4: Gapless sequence**
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.7**
  - [x] 1.5 Implement the roster reader in `services/engine/`
    - Reads the tier entry, returns no entry when missing, never reads a phone number
    - _Requirements: 8.1, 8.2, 8.3, 8.4_
  - [x] 1.6 Implement the light effect function in `services/engine/`
    - Single no-op body per "Light effect"; failures are logged, never thrown
    - _Requirements: 1.3, 6.1_

- [x] 2. Open and resolve paths
  - [x] 2.1 Implement the open path in `services/engine/`
    - Per "Open path": level 1 early return, wait validation, one create transaction, cancellation branches, idempotent StartExecution, started mark
    - New `msg` values from "Log msg catalogue"
    - _Requirements: 1.1, 1.2, 1.4, 1.6, 2.1, 2.2, 2.3, 2.6, 2.8, 2.9, 3.1, 3.2, 3.3, 3.5, 4.7_
  - [x] 2.2 Write property test for one incident per key
    - **Property 1: One incident per key**
    - **Validates: Requirements 1.1, 2.1, 2.2, 2.3, 2.8**
  - [x] 2.3 Write property test for retry after partial failure
    - **Property 3: Retry after partial failure**
    - **Validates: Requirements 2.9, 3.2, 3.3, 3.4, 3.5**
  - [x] 2.4 Implement the resolve path with the close transaction in `services/engine/`
    - Per "Resolve path": last-resolve maximum, ordering guard, one close transaction, light effect, StopExecution
    - _Requirements: 2.4, 2.5, 2.7, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6_
  - [x] 2.5 Write property test for ordering guards
    - **Property 2: Ordering guards**
    - **Validates: Requirements 2.4, 2.5, 2.6, 2.7, 6.6**
  - [x] 2.7 Write example tests for open and resolve
    - Level 1 open, the three valid CloudWatch-style examples through the engine, resolve from tier 1 wait, tier 2 wait, acked and unacknowledged states, stored incident fields
    - _Requirements: 1.3, 1.4, 1.6, 6.1, 6.2, 6.3, 7.5_

- [x] 3. Ingest seam
  - [x] 3.1 Replace the `accept` body in `services/ingest/accept.ts` with a call into `engine/`
    - Route, auth, validation, status codes and `incident_event_received` stay as they are
    - _Requirements: 3.1, 3.2, 3.4, 9.1_
  - [x] 3.2 Write property test for configuration validation
    - **Property 8: Input validation** (Tier_Wait part)
    - **Validates: Requirements 4.6, 4.7**
  - [x] 3.3 Amend the `escalation-adapter` spec, requirements 9, 10.1 and 10.3
    - Small edits for the engine call and the new configuration variables; keep the seven 10.6 `msg` strings unchanged
    - _Requirements: 9.3_

- [x] 4. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 5. Ack API and workflow handlers
  - [x] 5.1 Implement the Ack API handler in `services/ack-api/`
    - Per "Ack API": one transaction, then SendTaskSuccess, status table, no token in responses
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 5.8, 5.9_
  - [x] 5.2 Write property test for ack idempotence
    - **Property 7: Ack idempotence**
    - **Validates: Requirements 5.4, 5.7**
  - [x] 5.3 Write property test for input validation and Ack API status table tests
    - **Property 8: Input validation** (ack request part)
    - Example tests for each row of the status table, including late tier 1 ack
    - **Validates: Requirements 5.1, 5.3, 5.4, 5.5, 5.8**
  - [x] 5.4 Implement the stub light step in `services/notify-light/`
    - Writes `light_set`, then calls the light effect function
    - _Requirements: 1.3, 4.2_
  - [x] 5.5 Implement the stub call step in `services/notify-call/`
    - Per "Workflow": `call_requested`, token store on every attempt, SendTaskFailure with a named error for a missing entry or closed incident
    - _Requirements: 1.3, 4.1, 4.3, 8.1, 8.2, 8.3, 8.4_
  - [x] 5.6 Implement the wait-end guard in `services/mark-wait-ended/`
    - One handler for both tiers, results `acked`, `closed` or `escalate`
    - _Requirements: 4.2, 4.4, 4.5, 4.8, 5.6, 6.2_
  - [x] 5.7 Write property test for single outcome
    - **Property 5: Single outcome**
    - **Validates: Requirements 5.5, 5.6, 5.7, 6.1, 6.2, 6.3, 6.5, 7.5**
  - [x] 5.8 Write property test for branch timelines
    - **Property 6: Branch timelines**
    - **Validates: Requirements 1.3, 4.2, 4.4, 4.5, 4.8, 8.4**

- [x] 6. State machine and bundles
  - [x] 6.1 Write the ASL in `services/state-machine/` with the placeholders from "ASL placeholders"
    - Two tiers, each a Parallel of light and call, Catch edges into the guard
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.8_
  - [x] 6.2 Add esbuild bundles to `services/esbuild.config.mjs`, output in `services/dist/`
    - One bundle each for ack-api, notify-light, notify-call and mark-wait-ended; ingest bundles `engine/`
    - _Requirements: 9.1_
  - [x] 6.3 Write TestState tests behind `npm run test:sfn`
    - Add the `test:sfn` script to `services/package.json` (`npm run test:sfn`), excluded from `npm test`
    - Ack at tier 1, ack at tier 2, no ack, with a short wait from input, and the named-error path
    - _Requirements: 4.1, 4.3, 4.4, 8.4, 9.1_

- [x] 7. Scans
  - [x] 7.1 Write the core-independence scan
    - No import from `demo-harness/` or `infra/demo/` and no demo alarm name in `engine/` or handlers
    - _Requirements: 9.2, 9.5_
  - [x] 7.2 Write property test and scan for no phone data
    - **Property 9: No phone data**
    - **Validates: Requirements 8.2, 9.4**

- [x] 8. Final checkpoint - Ensure build, tests and type check pass
  - Run `npm run build`, `npx vitest run` and `npx tsc --noEmit` in `services/`; ask the user if questions arise.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.5", "1.6"] },
    { "id": 2, "tasks": ["1.3"] },
    { "id": 3, "tasks": ["1.4", "2.1", "2.4"] },
    { "id": 4, "tasks": ["2.2", "2.3", "2.5", "3.1"] },
    { "id": 5, "tasks": ["2.7", "3.2", "5.1", "5.4", "5.5", "5.6"] },
    { "id": 6, "tasks": ["5.2", "5.3", "5.7", "5.8", "6.1"] },
    { "id": 7, "tasks": ["6.2", "6.3"] },
    { "id": 8, "tasks": ["7.1", "7.2"] }
  ]
}
```
