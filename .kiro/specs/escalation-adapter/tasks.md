# Implementation Plan: escalation-adapter (M2 Detection, code side)

## Overview

Builds `services/cloudwatch-adapter`, `services/ingest`, `services/shared` and the esbuild build in TypeScript. Order: scaffold and test guard, shared validator and log helper, mapper pieces, signer and sender, adapter handler, ingest stub, fixtures and contract tests, guard tests, build, final checks. Each task points to the design section that defines its behaviour.

## Tasks

- [x] 1. Scaffold the services package and test support
  - [x] 1.1 Create package, TypeScript and Vitest configuration
    - Files: `services/package.json`, `services/tsconfig.json`, `services/vitest.config.ts`, `services/package-lock.json`
    - _Design: Build (strict TypeScript, verbatim module syntax), Testing Strategy_
  - [x] 1.2 Add the no-network and no-credentials test guard
    - Files: `services/tests/support/setup.ts`, `services/tests/support/setup.test.ts`
    - _Design: Testing Strategy (global setup)_
  - [x] 1.3 Add test helpers
    - Files: `tests/support/console-capture.ts`, `tests/support/contract-examples.ts`, `tests/support/contact-data.ts`
    - _Design: Testing Strategy_
    - _Requirements: 10.8_

- [x] 2. Shared validator and log helper
  - [x] 2.1 Implement `shared/validator.ts`
    - See design: Validator and redaction
    - _Requirements: 7.1, 9.4_
  - [x] 2.2 Implement `shared/log.ts`
    - See design: Log catalogue (value rules)
    - _Requirements: 10.5_
  - [x] 2.3 Write unit tests for the validator and log helper
    - Files: `tests/shared/validator.test.ts`, `tests/shared/log.test.ts`
    - _Design: Validator and redaction, Log catalogue_
    - _Requirements: 9.4, 10.5_

- [x] 3. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 4. Mapper pieces
  - [x] 4.1 Implement `readers.ts` and `timestamp.ts`
    - See design: Mapper, Timestamp
    - _Requirements: 5.1, 5.2, 5.3_
  - [x] 4.2 Implement `clean.ts`
    - See design: Summary cleaning
    - _Requirements: 6.1, 6.6_
  - [x] 4.3 Implement `mapper.ts`
    - See design: Mapper (check order, field mapping)
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 2.1, 2.2, 2.3, 3.1, 4.1, 4.2, 4.3, 5.1, 5.2, 5.3, 6.2, 6.3, 6.4, 6.5, 6.6_
  - [x] 4.4 Add fast-check arbitraries
    - File: `tests/support/generators.ts`
    - _Design: Testing Strategy_
  - [x] 4.5 Write unit tests for timestamp and clean
    - Files: `tests/cloudwatch-adapter/timestamp.test.ts`, `tests/cloudwatch-adapter/clean.test.ts`
    - _Requirements: 5.1, 5.2, 6.1, 6.6_
  - [x] 4.6 Write unit tests for the mapper
    - File: `tests/cloudwatch-adapter/mapper.test.ts`; includes equality with the contract `cloudwatch-open` and `cloudwatch-resolve` examples
    - _Requirements: 1.1, 2.1, 3.1, 4.2, 5.2, 5.3, 6.3_
  - [x] 4.7 Write property test for timestamp normalization
    - **Property 5: Timestamp normalization preserves the instant**
    - **Validates: Requirements 5.1**
  - [x] 4.8 Write property test for summary invariants
    - **Property 7: Summary invariants**
    - **Validates: Requirements 6.1**
  - [x] 4.9 Write property test for state to action and level
    - **Property 1: State maps to action and level**
    - **Validates: Requirements 1.1, 2.1, 4.1**
  - [x] 4.10 Write property test for identity fields
    - **Property 3: Identity fields are copied exactly**
    - **Validates: Requirements 2.2, 4.1**
  - [x] 4.11 Write property test for determinism
    - **Property 4: Mapping is deterministic**
    - **Validates: Requirements 1.3, 8.6**
  - [x] 4.12 Write property test for occurredAt source
    - **Property 6: occurredAt comes from the state timestamp, else from time**
    - **Validates: Requirements 5.1, 5.2, 5.3**
  - [x] 4.13 Write property test for summary source choice
    - **Property 8: Summary source choice**
    - **Validates: Requirements 6.2, 6.3**
  - [x] 4.14 Write property test for details
    - **Property 9: Details hold only the three keys**
    - **Validates: Requirements 6.4, 6.5, 6.6**
  - [x] 4.15 Write property test for schema validity of mapped events
    - **Property 10: Mapped events always validate**
    - **Validates: Requirements 1.2, 2.1, 6.4**
  - [x] 4.16 Write property test for alarm independence
    - **Property 12: Mapping does not depend on which alarm it is**
    - **Validates: Requirements 10.4**

- [x] 5. Signer, sender and config
  - [x] 5.1 Implement `signer.ts`
    - See design: Sender and signer (Region resolved at sign time)
    - _Requirements: 7.3, 7.5_
  - [x] 5.2 Implement `sender.ts`
    - See design: Sender and signer
    - _Requirements: 7.3, 7.4, 7.5, 7.6, 8.1, 8.2, 8.3, 8.4, 8.5, 8.6_
  - [x] 5.3 Implement `config.ts`
    - See design: Configuration catalogue
    - _Requirements: 10.1, 10.2_
  - [x] 5.4 Write unit tests for signer and config
    - Files: `tests/cloudwatch-adapter/signer.test.ts`, `tests/cloudwatch-adapter/config.test.ts`
    - _Requirements: 7.3, 7.5, 10.2_
  - [x] 5.5 Write unit tests for the sender
    - File: `tests/cloudwatch-adapter/sender.test.ts` (fake fetch, signer and delay)
    - _Requirements: 7.4, 7.6, 8.1, 8.2, 8.3, 8.4_
  - [x] 5.6 Write property test for retry classification
    - **Property 16: Retry classification**
    - **Validates: Requirements 7.6, 8.2, 8.3, 8.4**
  - [x] 5.7 Write property test for per-attempt request shape
    - **Property 18: Every attempt is a fresh signed manual-redirect POST**
    - **Validates: Requirements 7.3, 7.5, 7.6**
  - [x] 5.8 Write property test for signing Region resolution
    - **Property 19: Signing Region resolution**
    - **Validates: Requirements 7.3, 7.5**
  - [x] 5.9 Write property test for INGEST_URL
    - **Property 22: INGEST_URL must be set**
    - **Validates: Requirements 10.2**

- [x] 6. Adapter handler wiring
  - [x] 6.1 Implement `cloudwatch-adapter/handler.ts`
    - See design: Adapter handler flow, Log catalogue
    - _Requirements: 1.4, 3.2, 4.2, 5.2, 5.3, 6.3, 7.1, 7.2, 8.1, 8.3, 8.4, 10.5, 10.6, 10.7, 10.8_
  - [x] 6.2 Implement `cloudwatch-adapter/index.ts`
    - See design: Configuration catalogue
    - _Requirements: 7.3, 10.1, 10.2_
  - [x] 6.3 Write unit tests for the handler and entry
    - Files: `tests/cloudwatch-adapter/handler.test.ts`, `tests/cloudwatch-adapter/index.test.ts`
    - _Requirements: 3.2, 4.2, 5.2, 5.3, 6.3, 7.2, 8.1, 8.3, 8.4, 10.2, 10.6_
  - [x] 6.4 Write property test for ignored states
    - **Property 2: Other states are skipped and never sent**
    - **Validates: Requirements 3.1, 3.2**
  - [x] 6.5 Write property test for malformed input
    - **Property 11: Malformed identity never produces an event**
    - **Validates: Requirements 1.4, 2.3, 4.2**
  - [x] 6.6 Write property test for attempts and terminal lines
    - **Property 17: Attempts are bounded and end in one terminal line**
    - **Validates: Requirements 8.1, 8.2, 8.3, 8.4, 8.5, 8.6**

- [x] 7. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Ingest stub
  - [x] 8.1 Implement `ingest/body.ts`
    - See design: Ingest handler flow
    - _Requirements: 9.2, 9.3, 9.5_
  - [x] 8.2 Implement `ingest/accept.ts` and `ingest/handler.ts`
    - See design: Ingest handler flow, Log catalogue
    - _Requirements: 9.1, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.9, 10.3_
  - [x] 8.3 Implement `ingest/index.ts`
    - See design: Configuration catalogue (ingest reads no variable)
    - _Requirements: 10.1_
  - [x] 8.4 Write unit tests for body decoding and the ingest handler
    - Files: `tests/ingest/body.test.ts`, `tests/ingest/handler.test.ts`; contract example folders read at test time
    - _Requirements: 9.1, 9.2, 9.3, 9.5, 9.6, 9.7, 9.8_
  - [x] 8.5 Write property test for ingest acceptance
    - **Property 13: Ingest accepts exactly the valid events**
    - **Validates: Requirements 9.1, 9.3, 9.4, 9.9**
  - [x] 8.6 Write property test for ingest logging
    - **Property 14: Ingest logs one safe line**
    - **Validates: Requirements 9.6, 9.8, 10.3**
  - [x] 8.7 Write property test for no echo in 400 responses
    - **Property 15: 400 responses never echo the request**
    - **Validates: Requirements 9.6**

- [x] 9. Fixtures, contract tests and round trip
  - [x] 9.1 Create fixtures
    - Files under `tests/cloudwatch-adapter/fixtures/`; see design: Testing Strategy
    - _Requirements: 10.4_
  - [x] 9.2 Write the contract test
    - File: `tests/cloudwatch-adapter/contract.test.ts`; see design: Testing Strategy
    - _Requirements: 1.1, 2.1, 3.1, 9.1, 10.8_
  - [x] 9.3 Write property test for the adapter-to-stub round trip
    - **Property 21: Adapter output round trips through the stub**
    - **Validates: Requirements 9.1, 9.2**
  - [x] 9.4 Write property test for log line safety
    - **Property 20: Log lines are single-line JSON without secrets**
    - **Validates: Requirements 10.5, 10.7, 10.8**

- [x] 10. Guard tests
  - [x] 10.1 Implement the static guard
    - Files: `services/guard-scan.ts`, `services/tests/guard.test.ts`
    - _Design: Overview (the core never knows the demo), Testing Strategy_
    - _Requirements: 10.4_
  - [x] 10.2 Write the optional copy-and-delete test
    - File: `services/tests/repo-independence.test.ts`, skipped unless `SIRENUS_COPY_DELETE_TEST=1`
    - _Design: Testing Strategy_
    - _Requirements: 10.4_

- [x] 11. Build
  - [x] 11.1 Implement the esbuild script
    - Files: `services/esbuild.config.mjs`, `services/esbuild.config.d.mts`
    - _Design: Build_
  - [x] 11.2 Write build tests
    - File: `services/tests/build.test.ts`
    - _Design: Build, Testing Strategy_

- [x] 12. Final checkpoint - Run the full verification
  - Run `npx vitest run`, `npx tsc --noEmit` and `npm run build` from `services/`; all must exit 0 and produce `dist/cloudwatch-adapter.mjs` and `dist/ingest.mjs`. Ask the user if questions arise.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.1", "2.2", "4.1", "4.2", "5.1", "5.3", "8.1", "11.1"] },
    { "id": 2, "tasks": ["2.3", "4.3", "4.4", "4.5", "5.2", "5.4", "8.2", "9.1"] },
    { "id": 3, "tasks": ["4.6", "4.7", "4.8", "4.9", "4.10", "4.11", "4.12", "4.13", "4.14", "4.15", "4.16", "5.5", "5.6", "5.7", "5.8", "5.9", "6.1", "8.3", "8.4", "8.5", "8.6", "8.7", "9.3"] },
    { "id": 4, "tasks": ["6.2", "6.4", "6.5", "6.6", "9.2", "9.4"] },
    { "id": 5, "tasks": ["6.3", "11.2"] },
    { "id": 6, "tasks": ["10.1", "10.2"] }
  ]
}
```
