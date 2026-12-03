# Requirements Document

## Introduction

A dev-time MCP server so Kiro can check its own work against the deployed core: open a fake incident, read the timeline, ack, close. Input: `docs/briefs/p5-sirenus-mcp.md`. Runtime code never calls it.

## Glossary

- **Core**: the deployed ingest API, ack API and incident table, located through the core outputs file.
- **Call mode**: the `call_mode` value in the core outputs file, `stub` or `real`.

## Requirements

### Requirement 1: Configuration and startup

**User Story:** As Kiro, I want the server to start without AWS, so that I can still list its tools.

#### Acceptance Criteria

1. WHEN the server starts, THE sirenus-mcp SHALL expose four tools: `trigger_incident`, `get_timeline`, `ack_incident`, `resolve_incident`.
2. WHEN `SIRENUS_OUTPUTS` is set, THE sirenus-mcp SHALL read the core outputs from that path instead of the default core outputs file.
3. IF the outputs file or a key a tool needs is missing, THEN the tool SHALL return an error that names the missing file or key.
4. IF the outputs file or a key is missing, THEN the server SHALL still start.
5. WHEN a tool input is invalid, THE sirenus-mcp SHALL return a validation error without calling AWS.

### Requirement 2: Trigger an incident

**User Story:** As Kiro, I want to open a fake incident, so that I can exercise the golden path.

#### Acceptance Criteria

1. WHEN `trigger_incident` is called, THE sirenus-mcp SHALL send a signed manual-source `open` event to the ingest API.
2. THE sirenus-mcp SHALL accept level 1 or 2 and use level 2 WHEN the input has no level.
3. THE sirenus-mcp SHALL give each call a fresh `eventId` and a `dedupKey` of the form `manual:sirenus-mcp:<runId>`.
4. WHEN ingest answers 202, THE sirenus-mcp SHALL wait up to 10 s for the dedup lock to show the open incident id.
5. IF ingest answers anything but 202, THEN the sirenus-mcp SHALL return an error with the status and body.
6. IF the incident id does not appear within 10 s, THEN the sirenus-mcp SHALL return an error that includes the dedup key.
7. WHILE call mode is `real`, THE sirenus-mcp SHALL refuse `trigger_incident` unless the input has `confirmRealCall: true`.
8. THE `trigger_incident` description SHALL say that a real call is placed when call mode is `real`.
9. WHEN the open incident id is found, THE sirenus-mcp SHALL return it with the dedup key and the HTTP status.

### Requirement 3: Read the timeline

**User Story:** As Kiro, I want to read an incident and its events, so that I can check each step.

#### Acceptance Criteria

1. WHEN `get_timeline` is called, THE sirenus-mcp SHALL return the incident item and its events sorted by `seq`, read consistently.
2. IF the incident item does not exist, THEN the sirenus-mcp SHALL return `incident: null`.
3. THE sirenus-mcp SHALL drop every attribute whose name contains `phone` or `token`, case-insensitive, from the output.

### Requirement 4: Ack and resolve

**User Story:** As Kiro, I want to ack and close the incident, so that no test incident stays open.

#### Acceptance Criteria

1. WHEN `ack_incident` is called, THE sirenus-mcp SHALL send a signed ack with the incident id and channel (default `web`) to the ack API and return the status and body as received.
2. IF the ack API answers 409 `not_waiting`, THEN the sirenus-mcp SHALL retry up to 5 times, 1 s apart.
3. WHEN `resolve_incident` is called, THE sirenus-mcp SHALL send a signed `resolve` event with the same dedup key and no level, and return the HTTP status.
4. IF resolve answers anything but 202, THEN the sirenus-mcp SHALL return an error with the status and body.

### Requirement 5: Safe output

**User Story:** As the owner, I want no secrets in tool output, so that chat transcripts are safe to share.

#### Acceptance Criteria

1. THE sirenus-mcp SHALL sign every ingest and ack request with the developer's AWS credentials.
2. THE sirenus-mcp SHALL NOT return or log credentials, signed header values, phone numbers or roster items.
3. THE sirenus-mcp SHALL take every level, time and text from the input, the clock or fixed defaults.
