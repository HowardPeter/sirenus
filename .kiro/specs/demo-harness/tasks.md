# Implementation Plan: demo-harness (M1 Target App)

## Overview

Built bottom-up: scaffold, Prisma schema and client, shared libraries and seed, the two handlers, the build, then the Load_Generator, Seed_Fixture and Reset_Script. Tasks 1 to 9 are the deployed M1 work; tasks 10 to 15 add the load generator and reset. Design decisions are in `design.md`.

Verification for every task is `npx tsc --noEmit` (strict) and `npm run build`. Tasks 10 to 15 have no automated tests (see design, Testing Strategy). Requirement 8.1 of the original spec is replaced by adapter pool settings (see design, Open Questions).

## Tasks

- [x] 1. Set up project structure and dependencies
  - [x] 1.1 Create `demo-harness/package.json`
    - Runtime deps: `@prisma/client@^7`, `@prisma/adapter-pg@^7`, `pg` (explicit), `@aws-sdk/client-ssm`. Dev deps: `prisma@^7`, `esbuild`, `typescript`, `@types/aws-lambda`, `tsx`, `dotenv`
    - Scripts `build`, `prisma:generate`, `prisma:seed`; `"type": "module"`; update `.env.example` with missing variables
    - _Requirements: 11.1_
  - [x] 1.2 Create `demo-harness/tsconfig.json`
    - Strict, Node 22 target, NodeNext modules; include `src/`, `prisma/seed.ts`, `prisma.config.ts`; exclude `dist/` and `src/generated/prisma/`
    - _Requirements: 11.1_

- [x] 2. Define the Prisma schema and generate the client
  - [x] 2.1 Create `prisma/schema.prisma` per design, Prisma and database
    - _Requirements: 1.1, 2.1_
  - [x] 2.2 Create `prisma.config.ts` with `DIRECT_URL` datasource and the seed command
    - _Requirements: 4.1_
  - [x] 2.3 Run `npx prisma generate`; gitignore `src/generated/prisma/` and `dist/`
    - _Requirements: 1.1, 2.1_

- [x] 3. Checkpoint: Prisma generate succeeds and `tsc --noEmit` passes

- [x] 4. Implement shared library modules
  - [x] 4.1 Create `src/lib/db.ts` per design (adapter pool, module-scope singleton)
    - _Requirements: 1.4, 2.4_
  - [x] 4.2 Create `src/lib/fault-flag.ts`: cached SSM read, fail-open, pure `decideFault`
    - _Requirements: 3.1, 3.2, 3.3, 3.7_
  - [x] 4.3 Create `src/lib/logger.ts`: one JSON line per request
    - _Requirements: 5.2, 5.3, 5.4, 5.5, 5.6_
  - [x] 4.4 Create `src/lib/http.ts`: JSON, error and 503 helpers with `{ "message" }` bodies
    - _Requirements: 1.4, 2.2, 2.3, 2.4_

- [x] 5. Implement the seed script
  - [x] 5.1 Create `prisma/seed.ts` on `DIRECT_URL`, own client, upserting products and `order-001`… orders; stdout count; non-zero exit on failure
    - _Requirements: 4.1, 4.2, 4.3, 4.4_

- [x] 6. Checkpoint: `tsc --noEmit` passes for `src/lib/*` and `prisma/seed.ts`

- [x] 7. Implement the Lambda handlers
  - [x] 7.1 Create `src/catalog.ts`; no fault-flag import; 503 on database error, 500 otherwise
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 3.8, 5.1, 5.2_
  - [x] 7.2 Create `src/checkout.ts`: validate, fault check, product lookup, insert; db-timeout error string uses `SUPABASE_DB_HOST`
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 3.4, 3.5, 3.6, 5.1, 5.2_

- [x] 8. Configure the build
  - [x] 8.1 Create `esbuild.config.mjs`: catalog and checkout as ESM `.mjs`, `createRequire` banner, `@aws-sdk/client-ssm` external
    - _Requirements: 11.1_

- [x] 9. Final build verification
  - [x] 9.1 Run `npx tsc --noEmit` and `npm run build`; confirm `dist/catalog.mjs` and `dist/checkout.mjs`
    - _Requirements: 11.1_

- [x] 10. Add build tooling and the Seed_Fixture
  - [x] 10.1 Add scripts `typecheck` and `reset` (`tsx scripts/reset.ts`); extend `tsconfig.json` include to `scripts/**/*.ts`; add no dependencies
    - _Requirements: 9.1, 11.4_
  - [x] 10.2 Create `scripts/seed-fixture.ts` (no imports, at least 5 products) and make `seed.ts` read it with no product literals left
    - _Requirements: 4.1, 4.2, 11.4_

- [x] 11. Implement the Load_Generator core (`src/lib/loadgen-core.ts`)
  - [x] 11.1 Types, constants and `parseConfig`: defaults 20 and 30 only when unset; valid only if `^\d+$` and a safe integer; collect errors; comment that counts are per Invocation
    - _Requirements: 6.3, 6.4, 6.5, 6.6, 7.1, 11.2, 11.3_
  - [x] 11.2 `buildSchedule`, `percentile` and `summarize` per design, Load generator
    - _Requirements: 6.2, 6.5, 6.7, 8.1, 8.2, 8.3, 8.4_
  - [x] 11.3 `runLoad` with injected `fetch`, `now` and `sleep`; window abort sentinel; combined signal classification; 3 in flight; never throws, never retries
    - _Requirements: 6.1, 6.2, 6.8, 7.2, 7.3, 7.4, 7.5, 7.6, 8.2, 11.3_

- [x] 12. Implement the Load_Generator entry point
  - [x] 12.1 Create `src/loadgen.ts`: on config error log to stderr and an empty summary; else run and log one summary; `try/finally`; never throws
    - _Requirements: 6.1, 7.1, 7.6, 8.1_

- [x] 13. Implement the Reset_Script
  - [x] 13.1 Create `scripts/reset.ts` per design, Reset script: pure `parseArgs`, `hostOf` and `diffStock`; read-only `planReset`; transactional `applyReset`; checks before any client; dry-run default
    - Do not edit `prisma/seed.ts` or the fixture data
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 10.1, 10.2, 10.3, 10.4, 10.5, 11.4, 11.5_

- [x] 14. Configure the Load_Generator build
  - [x] 14.1 Add a second esbuild call: `src/loadgen.ts` to `dist/loadgen.mjs`, ESM, Node 22, nothing external, no banner; leave the catalog and checkout call unchanged
    - _Requirements: 11.2, 11.5_

- [x] 15. Final verification for the Load_Generator work
  - [x] 15.1 Verify type-check, bundle output and boundaries
    - `npx tsc --noEmit` covers `src/`, `scripts/` and `prisma/seed.ts`
    - `npm run build` makes all three bundles; the first two are unchanged; `dist/loadgen.mjs` has no `@aws-sdk` import; `dependencies` did not grow
    - `npm run reset -- --bogus` and `DIRECT_URL= npm run reset` both exit non-zero. Do not run reset with a real `DIRECT_URL` or `--yes` without asking the user
    - `git diff --stat` shows `src/catalog.ts`, `src/checkout.ts`, `prisma/schema.prisma` and `prisma/seed.ts` unchanged
    - _Requirements: 10.3, 10.4, 11.2, 11.3, 11.5_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.2"] },
    { "id": 1, "tasks": ["2.1", "2.2"] },
    { "id": 2, "tasks": ["2.3"] },
    { "id": 3, "tasks": ["4.1", "4.2", "4.3", "4.4", "5.1"] },
    { "id": 4, "tasks": ["7.1", "7.2"] },
    { "id": 5, "tasks": ["8.1"] },
    { "id": 6, "tasks": ["9.1"] },
    { "id": 7, "tasks": ["10.1"] },
    { "id": 8, "tasks": ["10.2"] },
    { "id": 9, "tasks": ["11.1", "13.1"] },
    { "id": 10, "tasks": ["11.2"] },
    { "id": 11, "tasks": ["11.3"] },
    { "id": 12, "tasks": ["12.1"] },
    { "id": 13, "tasks": ["14.1"] },
    { "id": 14, "tasks": ["15.1"] }
  ]
}
```
