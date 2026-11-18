# Implementation Plan: Voice Operator

## Overview

Build the pure shared modules first (Script_Builder, Voice_Config), then the configuration read and the retry budget, then the real call fork in `services/notify-call/`, the new Flow_Lambda, and the Tier_Hint in `services/ack-api/`. Property tests sit next to the code area they cover and live in `services/tests/<handler>/`, with fakes in `services/tests/support/`. Section names refer to design.md.

## Tasks

- [x] 0. Dependencies
  - [x] 0.1 Add `@aws-sdk/client-connect` and `@aws-sdk/client-ssm` to `services/package.json`
    - Exact version `3.1168.0`, no range, same as `client-dynamodb` and `client-sfn`; esbuild already bundles the SDK (`external: []` in `services/esbuild.config.mjs`), so no config change
    - _Requirements: 2.1_

- [x] 1. Shared Script_Builder and Voice_Config
  - [x] 1.1 Implement the Script_Builder in `services/shared/operator-script.ts`
    - Pure, per "Script_Builder": spoken order, elapsed wording, five-character escaping, verbatim summary, prosody on full sentences, M8 intro slot
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 4.7_
  - [x] 1.2 Implement Voice_Config parsing in `services/shared/operator-voice.ts`
    - Per "Voice_Config": JSON object with keys `voiceId` and `engine`; a malformed value is a `ParameterNotFound` failed start and never dials with a guessed voice
    - _Requirements: 4.7_
  - [x] 1.3 Write property test for Script determinism
    - **Property 8: Equal inputs give an identical Script; changed input changes only the matching sentences**
    - File `services/tests/shared/operator-script.determinism.property.test.ts`
    - **Validates: Requirements 4.1, 4.5**
  - [x] 1.4 Write property test for SSML escaping and verbatim summary
    - **Property 9: Well-formed SSML with verbatim text for any summary and name**
    - File `services/tests/shared/operator-script.escaping.property.test.ts`
    - **Validates: Requirements 4.6**
  - [x] 1.5 Write property test for Script order and tier 2 wording
    - **Property 10: Opening, order, key menu and the unanswered-primary sentence only for tier 2**
    - File `services/tests/shared/operator-script.order.property.test.ts`
    - **Validates: Requirements 4.2, 4.3, 4.4**
  - [x] 1.6 Write example tests for the Script and Voice_Config
    - Level 2 / tier 1 and level 3 / tier 2 Scripts, a name and summary with all five special characters
    - Voice_Config per "Voice_Config": valid JSON object parses; non-JSON, non-object, missing or empty key and non-string key are rejected as `ParameterNotFound`; extra keys ignored
    - File `services/tests/shared/operator-script.test.ts`
    - _Requirements: 3.3, 4.2, 4.4, 4.6, 4.7_

- [x] 2. Configuration read, retry policy and test fakes
  - [x] 2.1 Implement the retry policy and 5 s deadline in `services/shared/call-budget.ts`
    - Per "Retry policy and time budget": transient errors only, injectable clock
    - _Requirements: 3.2, 7.5_
  - [x] 2.2 Add fakes in `services/tests/support/`
    - `fake-connect.ts` with client-token semantics, `fake-ssm.ts` that can list invalid names, `fake-clock.ts`
    - _Requirements: 2.2, 3.2, 3.3_
  - [x] 2.3 Implement the configuration read in `services/notify-call/config.ts`
    - Per "Reading configuration": one `GetParameters` call with decryption, names from `SSM_PREFIX`, invalid names or empty values give `ParameterNotFound`
    - _Requirements: 2.1, 2.8, 3.3_
  - [x] 2.4 Write property test for the retry budget
    - **Property 6: Placed or failed within 5 s on a fake clock; only transient errors retried**
    - File `services/tests/shared/call-budget.property.test.ts`
    - **Validates: Requirements 3.2, 7.5**
  - [x] 2.5 Write property test for missing parameters
    - **Property 7: Invalid names or empty values never reach Connect and give `ParameterNotFound`**
    - File `services/tests/notify-call/config.property.test.ts`
    - **Validates: Requirements 2.1, 3.3**

- [x] 3. Real call fork in `services/notify-call/`
  - [x] 3.1 Add Call_Mode parsing and the stub fork to `services/notify-call/handler.ts`
    - Per "Call_Step". Replaces `escalation-engine` task 5.5; the stub path stays as it is.
    - _Requirements: 1.1, 1.2, 1.3, 1.4_
  - [x] 3.2 Write property test for mode selection
    - **Property 1: Only exact `stub` or `real` selects a mode; anything else runs as stub with one warning**
    - File `services/tests/notify-call/mode.property.test.ts`
    - **Validates: Requirements 1.1, 1.2, 1.3**
  - [x] 3.3 Implement the real fork in `services/notify-call/real-call.ts` and wire it into `handler.ts`
    - Per "Call_Step" and "Exactly one call per tier"; new `msg` values from "Log `msg` catalogue"
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.9, 3.1, 3.4, 3.5, 3.6, 3.7, 7.6_
  - [x] 3.4 Write property test for one call per tier
    - **Property 2: At most one distinct Connect contact per incident and tier under retries and lost answers**
    - File `services/tests/notify-call/one-call.property.test.ts`
    - **Validates: Requirements 2.2**
  - [x] 3.5 Write property test for call ordering
    - **Property 3: Connect is asked only after `call_requested` and the token store, never for a closed or acked incident**
    - File `services/tests/notify-call/ordering.property.test.ts`
    - **Validates: Requirements 2.5, 2.9**
  - [x] 3.6 Write property test for failed starts
    - **Property 5: The wait stays live, no timeline event, no failure signal, one three-field `call_start_failed`**
    - File `services/tests/notify-call/failed-start.property.test.ts`
    - **Validates: Requirements 3.1, 3.3, 3.4, 3.5**
  - [x] 3.7 Write example tests for the Connect request of the real fork (after 3.3)
    - Per "Call_Step" and "Exactly one call per tier": the five contact attributes with the names of `docs/briefs/m4-voice-operator-infra.md`, `ClientToken` from incident id and tier, no task token anywhere in the request, token stored on every run including retries, `call_placed` and `call_skipped` lines of "Log `msg` catalogue"
    - File `services/tests/notify-call/connect-request.test.ts`
    - _Requirements: 2.3, 2.4, 2.7_

- [x] 4. Checkpoint - Ensure all tests pass
  - Run `npm test` and `npm run typecheck` in `services/`. The M3 stub call tests (`CALL_MODE=stub`) of `escalation-engine` task 5.5 must still pass. Ask the user if questions arise.

- [x] 5. Flow_Lambda in `services/operator-flow-ack/`
  - [x] 5.1 Implement the handler in `services/operator-flow-ack/handler.ts` and `index.ts`
    - Per "Flow_Lambda"; new `msg` values from "Log `msg` catalogue"
    - Move the SigV4 signer from `services/cloudwatch-adapter/signer.ts` to `services/shared/signer.ts` and leave a one-line re-export at the old path so the adapter and its tests stay green; no second signer
    - _Requirements: 5.1, 5.2, 5.3, 5.4, 5.5, 5.8_
  - [x] 5.2 Write property test for the Flow_Lambda mapping
    - **Property 11: Result follows the Ack_API answer and returns within 4 s even when the Ack_API is slow**
    - File `services/tests/operator-flow-ack/mapping.property.test.ts`
    - **Validates: Requirements 5.2, 5.3, 5.4, 5.5**
  - [x] 5.3 Write example tests for absent or malformed call attributes
    - Per "Flow_Lambda": absent or malformed `incidentId` or `tier` returns `failed` and the Ack_API is not called
    - File `services/tests/operator-flow-ack/attributes.test.ts`
    - _Requirements: 5.1, 5.4_

- [x] 6. Tier_Hint in `services/ack-api/`
  - [x] 6.1 Add the Tier_Hint to `services/ack-api/handler.ts` and `ack.ts`
    - Per "Ack API: Tier_Hint". Extends `escalation-engine` task 5.1 (Ack API handler).
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9_
  - [x] 6.2 Write property test for hint decisions
    - **Property 12: Answers follow the decision order; `not_found` and `already_acked` win over any hint**
    - File `services/tests/ack-api/tier-hint.property.test.ts`
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.8**
  - [x] 6.3 Write property test for requests without a hint
    - **Property 13: A request with no hint gets the answer and writes it got before the hint existed**
    - File `services/tests/ack-api/no-hint.property.test.ts`
    - **Validates: Requirements 6.7**
  - [x] 6.4 Write property test for the hint race
    - **Property 14: One outcome for any interleaving of a hinted ack and the end of a Tier_Wait**
    - File `services/tests/ack-api/tier-hint-race.property.test.ts`
    - **Validates: Requirements 6.9**

- [x] 7. Checkpoint - Ensure all tests pass
  - Run `npm test` and `npm run typecheck` in `services/`. All M3 Ack API tests (no hint) and the M3 stub call tests must still pass. Ask the user if questions arise.

- [x] 8. Scans
  - [x] 8.1 Write property test for no phone data and extend the scan
    - **Property 4: No phone or source number in any item, event, log, input, attribute or response**
    - File `services/tests/notify-call/no-phone-data.property.test.ts`; add the real fork, `operator-flow-ack/` and the new shared modules to the scoped folders of `services/tests/engine/no-phone-data.scan.test.ts`
    - **Validates: Requirements 2.8, 3.7, 7.3**
  - [x] 8.2 Extend the independence scan in `services/tests/repo-independence.test.ts`
    - Cover `operator-flow-ack/` and the new shared modules
    - _Requirements: 7.1, 7.2, 7.4_

- [x] 9. Bundles
  - [x] 9.1 Add the `operator-flow-ack` entry to `services/esbuild.config.mjs`
    - The `notify-call` bundle now includes the real fork
    - _Requirements: 7.1_
  - [x] 9.2 Update `services/tests/build.test.ts` for the new bundle
    - Expect `operator-flow-ack.mjs` and the changed `notify-call.mjs` in `services/dist/`, each exporting `handler`
    - _Requirements: 7.1_

- [x] 10. Checkpoint - Ensure build, tests and type check pass
  - Run `npm run build`, `npm test` and `npm run typecheck` in `services/`; the bundles are in `services/dist/`. The M3 stub call tests and the M3 Ack API tests (no hint) must still pass. Ask the user if questions arise.

- [ ] 11. Owner-run manual check of the real call
  - [ ] 11.1 Owner-run: place the real call with Call_Mode `real` and record the result in the handbook experiment log
    - Primary rings within 60 s of the alarm; key 9 replays; no key makes the secondary ring; key 1 on the secondary gives `acked` with channel `phone` and tier 2; a late key 1 on the primary's call is told it is too late
    - Voice and `rate` checked by ear as in "Testing Strategy"; with Call_Mode `stub` the golden path still passes steps 2, 3 and 5
    - _Requirements: 1.4, 2.1, 2.6, 4.7, 5.1, 5.6, 5.7, 6.3_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["0.1", "1.1", "1.2", "2.1", "2.2"] },
    { "id": 1, "tasks": ["1.3", "1.4", "1.5", "1.6", "2.3", "3.1"] },
    { "id": 2, "tasks": ["2.4", "2.5", "3.2", "3.3", "5.1", "6.1"] },
    { "id": 3, "tasks": ["3.4", "3.5", "3.6", "3.7", "5.2", "5.3", "6.2", "6.3", "6.4"] },
    { "id": 4, "tasks": ["8.1", "8.2", "9.1"] },
    { "id": 5, "tasks": ["9.2"] },
    { "id": 6, "tasks": ["11.1"] }
  ]
}
```
