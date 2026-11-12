# Design Document: demo-harness (M1 Target App)

## Overview

The Target_App is the workload the Nightmare Drill breaks: two Lambdas (`GET /catalog`, `POST /checkout`) behind an API Gateway HTTP API, reading and writing Supabase Postgres through Prisma 7. A fault flag in SSM degrades checkout so CloudWatch alarms fire, without touching the deployment or FIS and without breaking Supabase itself.

Everything lives under `demo-harness/` and imports nothing from `services/`, `web/`, `firmware/` or `mcp/`. The app never emits or consumes `contracts/incident-event`; it only produces CloudWatch signals. Deleting it leaves the core deployable (Requirement 11).

Two pieces make drills repeatable. The Load_Generator Lambda sends steady traffic once a minute while its schedule is enabled. The Reset_Script returns the database to the seeded state. The Seed_Fixture is the only place the seeded products are defined.

This spec delivers code only. Kiro edits no Terraform. The deployment contract for Claude Code is under "Deployment contract".

## Architecture

```mermaid
flowchart LR
  subgraph Infra["infra/demo (Claude Code)"]
    EB[EventBridge Scheduler] --> GenL[loadgen Lambda]
    GenL -->|HTTP| APIGW[API Gateway HTTP API]
    SSM[(SSM fault flag)]
    CW[CloudWatch alarms]
  end
  APIGW --> Catalog[catalog Lambda]
  APIGW --> Checkout[checkout Lambda]
  Checkout -->|GetParameter, 5s cache| SSM
  Catalog --> DB[(Supabase: products, orders)]
  Checkout --> DB
  Catalog --> CW
  Checkout --> CW
```

A healthy checkout runs: validate body, read the cached fault flag, no fault, look up the product, insert the order, return 201, log one line. A faulted request branches at the fault check. `db-timeout` and `error` return 500 without touching the database; `latency` waits and then continues normally. The catalog never reads SSM and never faults.

The Load_Generator parses its config, builds a merged request schedule for the 50 s Run_Window, runs it with at most 3 requests in flight, and logs one Run_Summary. It talks to the Target_App only over HTTP through API Gateway, so per-route gateway metrics reflect its traffic. The Reset_Script is a developer task (`npm run reset`) that connects directly with `DIRECT_URL`, like the Seed_Script.

## Layout

- `prisma/schema.prisma`, `prisma.config.ts`, `prisma/seed.ts`: schema, CLI config, seed.
- `scripts/seed-fixture.ts`: Seeded_Products; data only, no imports.
- `scripts/reset.ts`: Reset_Script.
- `src/lib/db.ts`: Prisma client singleton.
- `src/lib/fault-flag.ts`: SSM read, cache, fault decision.
- `src/lib/logger.ts`: one structured line per request.
- `src/lib/http.ts`: response helpers.
- `src/lib/loadgen-core.ts`: pure load-generator logic plus the runner.
- `src/catalog.ts`, `src/checkout.ts`, `src/loadgen.ts`: Lambda entry points.
- `esbuild.config.mjs`: bundles; output in `dist/`.

Tests sit next to the code as `*.test.ts`.

## Decisions

### Prisma and database

- **Prisma 7, `prisma-client` generator, `@prisma/adapter-pg`.** Prisma 7 needs an `output` dir, takes no URL in the schema, and ships no native engine, so there is no `binaryTargets` question on Node 22. The generated client lives in `src/generated/prisma/` and is gitignored.
- **Split connection config.** `prisma.config.ts` points the CLI (migrate, seed) at `DIRECT_URL`. The Lambdas use the transaction pooler `DATABASE_URL` through the adapter. The Seed_Script and Reset_Script build their own client on `DIRECT_URL` and never import `db.ts`.
- **Pool limits on the adapter, not URL params.** `max: 1`, 2 s connect timeout, 2 s query timeout. One warm container holds one pooled connection, and a slow query becomes a 503 and not a hang (Requirements 1.4, 2.4).
- **One client per container.** Created at module scope and reused on warm starts; no per-request `$disconnect()`.
- **Schema.** `products` holds `id` (cuid), `name`, `price` (float) and `stock` (int). `orders` holds `id` (cuid), `productId` (relation to products), `quantity`, `totalPrice` and `createdAt` (default now). Tables are mapped with `@@map`. See `prisma/schema.prisma`.

### Fault switch

- **SSM JSON, checkout only, fail-open.** SSM is the project standard for non-secret config. A 5 s in-memory cache avoids a call per request and bounds staleness during a drill. A missing, malformed, expired or unreadable flag means "process normally", and a read failure caches a "no flag" state so SSM is not retried on every request (Requirements 3.2, 3.3, 3.7).
- **Faults are simulated at the Lambda layer.** FIS cannot reach Supabase, so `db-timeout`, `error` and `latency` are waits and short-circuit returns. No fault queries the database, so drills never corrupt data and are repeatable (Requirements 3.4 to 3.6).
- **Pure decision, side-effecting read.** The draw against `rate` is a pure function of flag, time and a random draw; only the SSM read has effects. This keeps the decision testable.
- **The db-timeout host comes from `SUPABASE_DB_HOST`.** The pooler host in `DATABASE_URL` differs from the direct `db.<project>.supabase.co` host the error string must show, so it cannot be inferred.
- **Handlers return 5xx, never throw.** The drill's 5xx alarm watches the API Gateway `5xx` metric, not Lambda `Errors`. Database connection and timeout errors map to 503; any other exception maps to 500 with a generic message (Requirement 5.1).
- **Stock is ignored.** Checkout never reads or changes `stock`, so the load run cannot cause a 5xx by itself (Requirement 2.5).

### Load generator

- **Scheduled Lambda with a 50 s window.** One minute is the finest Scheduler granularity, so each run spreads its requests over 50 s. That leaves about 10 s of slack so runs do not overlap. Reserved concurrency of 1 enforces it (Requirement 6.1).
- **Counts are per Invocation, never scaled.** `CHECKOUT_PER_MIN` and `CATALOG_PER_MIN` set request counts; the window only sets spacing (Requirements 6.5, 6.6).
- **Pure core, thin shell.** Config parsing, schedule, percentiles and summary are pure functions in `loadgen-core.ts`. The runner takes `fetch`, a clock and a sleep function as parameters. `loadgen.ts` only wires in the real ones.
- **Deterministic traffic.** Round-robin products and evenly spaced offsets, no randomness, so the same config sends the same schedule ("fear is data"). The two routes merge in offset order, catalog first on ties. Round-robin restarts at the first product each Invocation (Requirements 6.2, 6.7).
- **Late start, not skip.** With 3 requests in flight, the next request waits for a slot and starts late. No request starts at or after the window end (Requirement 6.8).
- **Timeout versus cut.** Each request's signal combines a 4 s timeout with the window abort, and the reason of whichever fired first classifies the outcome: timeout, cut, or other failure as `error`. Cut stays apart from timeout so the end-of-window abort never looks like a Target_App latency problem (Requirements 7.2, 7.3).
- **Capped concurrency protects the signal.** A fixed cap of 3 stops the load generator adding load when the Target_App slows, so a faulted checkout shows as errors and latency and not as a traffic spike.
- **Never throws, never retries.** A failing load run would add noise to its own `Errors` metric and hide the drill signal. Every request is wrapped, and a `finally` guarantees one summary line (Requirements 7.4 to 7.6).
- **Config errors still log an empty summary.** Requirements 7.1 and 8.1 read together: "one Run_Summary per Invocation" stays true without exception, and CloudWatch shows that the run did nothing.
- **Percentiles use completed requests only.** "Completed" means any HTTP response. Errors, timeouts and cuts are counted but excluded from `p50` and `p99`, since they have no service latency. Nearest-rank is used because it needs no interpolation and always returns an observed value (Requirements 8.3, 8.4).
- **Zero runtime dependencies.** Built-in `fetch`, `AbortController` and `AbortSignal` only. The Run_Summary is an ops log line, not an incident event, so `contracts/incident-event` is not involved (Requirement 11.2).
- **HTTP only.** No AWS SDK and no direct Lambda invoke, because the gateway per-route metrics exist only for traffic that goes through it (Requirement 11.3).

### Reset script

- **Absolute values, one transaction.** Stock is set to the fixture value, not adjusted by a delta, which makes a second run a no-op. `updateMany` is used and not `upsert`, so reset never creates products. Only rows whose stock differs are written, so the dry-run list and the `--yes` count always agree (Requirements 9.5, 9.7).
- **Dry-run is the default and has no override.** The script deletes data. No write happens without `--yes`, no second flag or env var disables the dry-run, and no write call is reachable on the dry-run path (Requirements 9.2, 10.5).
- **Checks run before any client exists.** Order: arguments, then `DIRECT_URL` present, then host parse, then client. Failures print to stderr, exit non-zero and open no connection (Requirements 10.3, 10.4).
- **`DIRECT_URL` only, host only in output.** Falling back to the runtime `DATABASE_URL` could wipe the wrong database. The host name is printed so the operator sees the target, and the connection string is never printed, including in errors (Requirements 9.4, 10.2).
- **Output formats.** Dry-run prints a "DRY RUN" banner, the host, the order count, the stock changes as `id: from -> to`, and a hint to re-run with `--yes`. A run with `--yes` prints the host and one line of deleted and restored counts. Exact text is in `scripts/reset.ts`.

### Seed fixture

- **One data-only module, three consumers.** The Seed_Script, Reset_Script and Load_Generator import `seed-fixture.ts`. It has no imports, so the Load_Generator bundle does not pull in Prisma or `pg` (Requirement 11.4).
- **The deployed M1 files are frozen.** `src/catalog.ts`, `src/checkout.ts`, `prisma/schema.prisma`, `prisma/seed.ts` and the fixture data do not change in this work (Requirement 11.5).

### Build

- **Two esbuild calls, both ESM `.mjs` for Node 22.** Catalog and checkout share the deployed call: a `createRequire` banner for bundled CommonJS such as `pg`, and `@aws-sdk/client-ssm` external because the runtime provides it. The Load_Generator has its own call with nothing external and no banner. `pg` is an explicit dependency, or esbuild strips it (prisma/prisma#27506).
- **HTTP API with proxy integration.** It gives per-request control of status and body for 400, 404, 500 and 503, and is cheaper and simpler than a REST API for two routes. This is an infra assumption.

## Error Handling

- **Checkout:** 400 for invalid body (checked before any database or SSM call), 404 for unknown product (looked up only when not faulted), 503 for database connection or timeout, 500 for faults `db-timeout` and `error`, and 500 `internal error` for any other exception.
- **Catalog:** 200 or 503, never faulted.
- **Every path** emits exactly one log line and one response.
- **Load_Generator:** network error is `error`, over 4 s is `timeout`, non-2xx is recorded under its status, window end is `cut`. The handler returns before 55 s and never throws.
- **Reset_Script:** refusals and database failures exit non-zero; with `--yes` the transaction rolls back on failure.

## Deployment contract

This catalogue is consumed by Claude Code for `infra/demo/`. This spec edits no Terraform or `infra/` file.

| Env var | Used by | Default | Purpose |
| --- | --- | --- | --- |
| `DATABASE_URL` | catalog, checkout | required | Transaction pooler string |
| `DIRECT_URL` | Prisma CLI, Seed_Script, Reset_Script | required locally | Direct connection; the only variable Reset_Script reads |
| `FAULT_FLAG_PARAM` | checkout | required | SSM parameter name of the Fault_Flag |
| `SUPABASE_DB_HOST` | checkout | required | Direct database host for the db-timeout error string |
| `BASE_URL` | loadgen | required | API Gateway invoke URL |
| `CHECKOUT_PER_MIN` | loadgen | 20 | Checkout requests per Invocation |
| `CATALOG_PER_MIN` | loadgen | 30 | Catalog requests per Invocation |

| Handler | Bundle | Handler string |
| --- | --- | --- |
| Catalog_Handler | `demo-harness/dist/catalog.mjs` | `catalog.handler` |
| Checkout_Handler | `demo-harness/dist/checkout.mjs` | `checkout.handler` |
| Load_Generator | `demo-harness/dist/loadgen.mjs` | `loadgen.handler` |

IAM:
- Checkout role: `ssm:GetParameter` on the one Fault_Flag parameter, plus basic Logs access.
- Catalog role: basic Logs access only.
- Load_Generator role: basic Logs access only. No SSM, no `lambda:InvokeFunction`, no VPC, no database or other AWS access.

Scheduler (owned by Claude Code):
- Expression `rate(1 minute)` targeting the Load_Generator ARN.
- The Scheduler's own role holds `lambda:InvokeFunction` on that ARN.
- State is DISABLED by default through Terraform variable `loadgen_enabled`, default `false`. It is enabled only for M2 tests and drills.
- The schedule name is written to the repo outputs file, with the function name, function ARN and API invoke URL, so a drill can enable it.

Lambda settings:
- Runtime `nodejs22.x` for all three.
- Checkout timeout about 5 s, since `db-timeout` waits 3 s.
- Load_Generator timeout at least 60 s (a run takes up to about 55 s) and reserved concurrency 1.
- No VPC; Supabase is reached over the public internet.

## Correctness Properties

- P1: the catalog never reads or applies the Fault_Flag (3.8)
- P2: a missing, invalid, expired or unreadable flag never changes checkout behavior (3.3, 3.7)
- P3: a fault is applied only when a valid flag exists and the draw is below `rate` (3.4 to 3.6)
- P4: every request produces exactly one log line and one response (5.2, 5.3)
- P5: checkout never returns 5xx because of `stock` (2.5)
- P6: the same config yields the same request schedule (6.2, 6.7)
- P7: no more than 3 requests are in flight, and none starts at or after 50 s (6.8, 7.3)
- P8: every started request yields exactly one outcome, and the run never throws (7.4, 7.6)
- P9: timeout and cut are never confused (7.2, 7.3, 8.2)
- P10: an Invocation emits exactly one Run_Summary (8.1)
- P11: without `--yes`, no write is reachable (9.2, 9.8)
- P12: two successive `--yes` runs leave the same state, and the second reports 0 and 0 (9.7)
- P13: a bad argument or missing `DIRECT_URL` opens no connection (10.3, 10.4)

## Testing Strategy

- Vitest with a mocked Prisma client and mocked SSM client covers the Catalog_Handler and Checkout_Handler: status codes, validation, rounding, fault modes, cache behavior and one log line per request (Requirements 1 to 3, 5).
- The Load_Generator, Seed_Fixture and Reset_Script have no automated tests, by owner decision. They are verified by `npx tsc --noEmit` and `npm run build`.
- Reset refusals need no database: a bad argument and an empty `DIRECT_URL` both exit non-zero.
- `git diff` confirms the frozen M1 files are unchanged.
- The Scheduler, Lambda settings and IAM are infra. End-to-end behavior is covered by `scripts/golden-path`.

## Open Questions

- Requirement 8.1 in the original spec asked for `connection_limit=1` and `pgbouncer=true` URL parameters. Those are Prisma 6 concepts, and the deployed code uses adapter pool settings with the same intent. Owner decides whether to accept this as final.
- The Requirements section no longer states Node 22, TypeScript strict mode, `tsc --noEmit` and the per-handler bundle paths, as the spec style bars requirements about the build. They now live in this design and in tasks.md. Owner confirms.
