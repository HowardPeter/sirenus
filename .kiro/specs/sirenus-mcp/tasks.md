# Implementation Plan: sirenus-mcp

## Overview

Build `mcp/` bottom-up, then register it and run the live check. Design decisions are in design.md.

## Tasks

- [x] 1. Scaffold `mcp/` (package.json, tsconfig, Vitest config) and install dependencies
  - _Requirements: 1.1_
- [x] 2. Config loader and SigV4 signer (`config.ts`, `signer.ts`)
  - _Requirements: 1.2, 1.3, 1.4, 5.1_
- [x] 3. Event builders and table reads with redaction (`events.ts`, `table.ts`)
  - _Requirements: 2.3, 3.1, 3.2, 3.3_
- [x] 4. Tool handlers and server entry (`tools.ts`, `index.ts`)
  - _Requirements: 1.1, 1.5, 2.1, 2.2, 2.4, 2.5, 2.6, 2.7, 2.8, 2.9, 4.1, 4.2, 4.3, 4.4, 5.2, 5.3_
- [x] 5. Unit tests for the brief's six cases
  - _Requirements: 1.3, 2.1, 2.7, 3.1, 3.3, 4.2, 5.1, 5.2_
- [x] 6. Register the server in `.kiro/settings/mcp.json`, add README lines, run the live check and save `live-check.md`
  - _Requirements: 1.1_

## Notes

None.

## Task Dependency Graph

```json
{ "waves": [
  { "id": 1, "tasks": ["1"] },
  { "id": 2, "tasks": ["2", "3"] },
  { "id": 3, "tasks": ["4"] },
  { "id": 4, "tasks": ["5"] },
  { "id": 5, "tasks": ["6"] }
] }
```
