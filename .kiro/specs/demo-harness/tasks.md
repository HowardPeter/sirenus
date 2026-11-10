# Implementation Plan: demo-harness (M1 Target App)

## Overview

The demo-harness target app is a small e-commerce API: two Lambda functions (`GET /catalog`, `POST /checkout`) behind an API Gateway HTTP API, reading and writing Supabase Postgres through Prisma 7. Everything lives under `demo-harness/` and imports nothing from `services/`, `web/`, `firmware/`, or `mcp/`. A fault switch (JSON flag in SSM, checkout-only, fail-open) lets a drill operator degrade checkout so CloudWatch alarms fire without touching the deployment or FIS.

The implementation is built bottom-up: project scaffold and dependencies first, then the Prisma schema and generated client, then the shared library modules and seed script, then the two Lambda handlers, then the per-handler esbuild config, and finally a build verification checkpoint. Tasks 1 to 9 have no tests; their verification is `npx tsc --noEmit` (TypeScript strict) and `npm run build` producing `dist/catalog.mjs` and `dist/checkout.mjs` (ESM). Tasks 10 to 15 add the Load_Generator (pure core, Lambda entry point, ESM bundle `dist/loadgen.mjs`), the shared Seed_Fixture, and the Reset_Script. They also have no tests; they are verified the same way, with `npx tsc --noEmit` and `npm run build` also producing `dist/loadgen.mjs`.

Kiro writes code only. Terraform and `infra/` are out of scope; environment variables, IAM permissions, and bundle paths are enumerated in the design doc (fulfilling Requirement 10), not produced as code.

## Tasks

- [x] 1. Set up project structure and dependencies
  - [x] 1.1 Create `demo-harness/package.json`
    - Add runtime dependencies: `@prisma/client@^7`, `@prisma/adapter-pg@^7`, `pg` (explicit dependency, not just a peer dep, so esbuild bundles it — see Prisma issue #27506), `@aws-sdk/client-ssm`
    - Add dev dependencies: `prisma@^7`, `esbuild`, `typescript`, `@types/aws-lambda`, `tsx` (runs the seed/config TS), `dotenv`
    - Add scripts: `build` (runs the esbuild config), `prisma:generate` (`prisma generate`), `prisma:seed` (`prisma db seed`)
    - Set `"type": "module"` so the project defaults to ESM (the esbuild output is therefore ESM, not CJS — see task 8.1)
    - Run `npm install` so the toolchain (prisma, esbuild, tsc) is available for later steps
    - Add new variables to .env.example if .env.example missing necessary environment variables.
    - _Requirements: 7.1, 7.3, 8.3_
  - [x] 1.2 Create `demo-harness/tsconfig.json`
    - TypeScript strict mode, Node 22 `lib`/`target`, `module: "NodeNext"` and `moduleResolution: "NodeNext"` (ESM-compatible, matching the esbuild ESM output)
    - Include `src/`, `prisma/seed.ts`, and `prisma.config.ts`; exclude `dist/` and `src/generated/prisma/` from being re-emitted
    - _Requirements: 7.2_

- [x] 2. Define the Prisma schema and generate the client
  - [x] 2.1 Create `demo-harness/prisma/schema.prisma`
    - `generator client` with `provider = "prisma-client"` and `output = "../src/generated/prisma"` (Prisma 7 format; no `url`/`directUrl`, no `engineType`, no `previewFeatures`)
    - `datasource db { provider = "postgresql" }` (no URL in schema — runtime adapter supplies it)
    - `Product` model: `id` String `@id @default(cuid())`, `name` String, `price` Float, `stock` Int, `orders Order[]`, `@@map("products")`
    - `Order` model: `id` String `@id @default(cuid())`, `productId` String, `quantity` Int, `totalPrice` Float, `createdAt` DateTime `@default(now())`, `product Product @relation(fields: [productId], references: [id])`, `@@map("orders")`
    - _Requirements: 4.1, 4.2, 4.3_
  - [x] 2.2 Create `demo-harness/prisma.config.ts`
    - Use `defineConfig`/`env` from `prisma/config`, with `import "dotenv/config"` at the top
    - `schema: "prisma/schema.prisma"`, `migrations.path: "prisma/migrations"`, `datasource.url: env("DIRECT_URL")`
    - Add a `seed` command (e.g. `seed: "tsx prisma/seed.ts"`) so `npx prisma db seed` runs the seed script
    - _Requirements: 4.4_
  - [x] 2.3 Generate the Prisma client
    - Run `npx prisma generate`; confirm it produces `demo-harness/src/generated/prisma/` (the `client` import path used by `db.ts`, `seed.ts`, and the handlers)
    - Add `src/generated/prisma/` and `dist/` to `demo-harness/.gitignore` so generated/built artifacts are not committed
    - _Requirements: 4.1, 4.2_

- [x] 3. Checkpoint — verify Prisma setup
  - Ensure `npx prisma generate` succeeds and `src/generated/prisma/` is populated; ensure `npx tsc --noEmit` passes for `prisma.config.ts` and the generated client. Ask the user if questions arise.

- [x] 4. Implement shared library modules
  - [x] 4.1 Create `demo-harness/src/lib/db.ts`
    - `PrismaClient` singleton instantiated at module scope (outside any handler) with a `PrismaPg` adapter using `DATABASE_URL`
    - Adapter pool settings: `max: 1`, `connectionTimeoutMillis: 2000`, `query_timeout: 2000` (Prisma 7 pool config on the adapter, not URL params)
    - Export the shared `prisma` instance; never call `$disconnect()` per request
    - _Requirements: 4.3, 8.1, 8.2, 8.3_
  - [x] 4.2 Create `demo-harness/src/lib/fault-flag.ts`
    - `FaultMode` type (`"db-timeout" | "error" | "latency"`) and `FaultFlag` interface (`mode`, `rate`, `latencyMs?`, `until`)
    - `getFaultFlag()`: read the SSM parameter named by `FAULT_FLAG_PARAM` via `@aws-sdk/client-ssm` `GetParameterCommand`, parse JSON; cache the result in a module-level variable for 5 s and re-read only after the cache expires
    - Fail-open: missing, invalid, or past-`until` flag returns `null`; on any SSM read failure, cache a "no flag" sentinel for 5 s (no per-request retries) and log a warning to stdout
    - `decideFault(flag, now, draw)`: pure decision returning `{ faulted, mode }` — `faulted` is true only when a valid, non-expired flag exists and `draw < rate`
    - _Requirements: 3.1, 3.2, 3.3, 3.7_
  - [x] 4.3 Create `demo-harness/src/lib/logger.ts`
    - `RequestLog` interface: `route` ("/catalog" | "/checkout"), `status`, `latencyMs`, `faultMode` (FaultMode | null), `requestId`, optional `error`
    - `logRequest(entry)`: emits exactly one line via `console.log(JSON.stringify(entry))`
    - _Requirements: 9.3, 9.5, 9.6, 9.7_
  - [x] 4.4 Create `demo-harness/src/lib/http.ts`
    - Response helpers returning `APIGatewayProxyResultV2`: `json(status, body)`, `error(status, message)`, `timeout(message)` (503)
    - All error bodies are `{ "message": ... }`; success bodies set `Content-Type: application/json`
    - _Requirements: 1.4, 2.2, 2.3, 2.4_

- [x] 5. Implement the seed script
  - [x] 5.1 Create `demo-harness/prisma/seed.ts`
    - `import "dotenv/config"` at top; create its own `PrismaClient` with a `PrismaPg` adapter using `DIRECT_URL` (direct/session connection, not the runtime pooler) — do not import `src/lib/db.ts`
    - Upsert at least 5 `Product` rows with fixed ids `prod-001`, `prod-002`, … as the upsert key; each row has a non-empty `name`, `price > 0`, `stock >= 0`; re-running overwrites `name`/`price`/`stock` for an existing id
    - Upsert at least 10 `Order` rows with fixed ids `order-001`, `order-002`, … as the upsert key, after the products are written; each row references an existing seeded `productId`, has `quantity >= 1` and `totalPrice = round(price * quantity, 2)`; re-running overwrites `productId`/`quantity`/`totalPrice` for an existing id
    - On success, print the count of product and order rows written to stdout; on DB failure, print an error to stderr and exit with a non-zero exit code
    - _Requirements: 5.1, 5.2, 5.3, 5.4_

- [x] 6. Checkpoint — verify library and seed type-check
  - Ensure `npx tsc --noEmit` passes for `src/lib/*` and `prisma/seed.ts`. Ask the user if questions arise.

- [x] 7. Implement the Lambda handlers
  - [x] 7.1 Create `demo-harness/src/catalog.ts`
    - `handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2>`; reads all `Product` rows via the shared `prisma` client and returns `200` with a JSON array of `{ id, name, price, stock }` (empty `[]` when the table is empty)
    - Never import the fault-flag module; `faultMode` in the log line is always `null`
    - On a pg/Prisma connection or timeout error, return `503` with an error object; on any other exception, return `500`
    - Emit exactly one structured log line per request with `requestId` from the API Gateway request context; record `startTime` to compute `latencyMs`
    - CloudWatch `AWS/Lambda` `Invocations`/`Duration` are emitted automatically — no custom metrics code
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 3.8, 6.1, 9.1_
  - [x] 7.2 Create `demo-harness/src/checkout.ts`
    - `handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2>`; pipeline: parse body → validate (`productId` non-empty string; `quantity` positive integer 1..1000) → consult `getFaultFlag()` + `decideFault()` → apply fault or proceed
    - Validation failure → `400`; unknown `productId` → `404`; pg/Prisma connection/timeout error → `503`; any other exception → `500`
    - Faults (applied only when selected): `db-timeout` → wait 3000 ms, return `500`, set the log `error` to `"Postgres connection timeout (<SUPABASE_DB_HOST>:5432)"` using the `SUPABASE_DB_HOST` env var; `error` → return `500` immediately; `latency` → wait `latencyMs`, then run the normal path (same status/body as a healthy request)
    - Success: insert one `Order`, compute `totalPrice = round(price * quantity, 2)`, return `201` with `{ id, productId, quantity, totalPrice, createdAt }`
    - Emit exactly one structured log line per request carrying the active `faultMode` (or `null`) and the db-timeout `error` when applicable; `requestId` from the API Gateway request context
    - CloudWatch metrics are automatic — no custom metrics code
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.4, 3.5, 3.6, 6.2, 9.2_

- [x] 8. Configure the build
  - [x] 8.1 Create `demo-harness/esbuild.config.mjs`
    - Two entry points: `src/catalog.ts` → `dist/catalog.mjs` and `src/checkout.ts` → `dist/checkout.mjs`
    - `format: "esm"`, `platform: "node"`, `target: "node22"`, `bundle: true`, `outdir: "dist"`, `outExtension: { ".js": ".mjs" }`
    - A `banner` that defines `require` with `createRequire(import.meta.url)`, because bundled CommonJS dependencies such as `pg` call `require()` in ESM output
    - Mark `@aws-sdk/client-ssm` as `external` (provided by the Lambda runtime); bundle `pg`, `@prisma/adapter-pg`, and the generated Prisma client in
    - `npm run build` produces both bundles in a single invocation
    - _Requirements: 7.1, 8.4, 8.5_

- [x] 9. Final build verification
  - [x] 9.1 Verify type-check and bundle output
    - Run `npx tsc --noEmit` and confirm it passes under TypeScript strict mode
    - Run `npm run build` and confirm `demo-harness/dist/catalog.mjs` and `demo-harness/dist/checkout.mjs` exist as valid ESM bundles targeting Node 22
    - _Requirements: 7.2, 8.4, 8.5_

- [x] 10. Add build tooling and the Seed_Fixture
  - [x] 10.1 Update `demo-harness/package.json` and `tsconfig.json` for the reset task
    - Add scripts: `"typecheck": "tsc --noEmit"` and `"reset": "tsx scripts/reset.ts"`
    - Update `tsconfig.json` `include` to cover `src/**/*.ts`, `scripts/**/*.ts`, `prisma/seed.ts`, and `prisma.config.ts` (excluding `dist/` and `src/generated/prisma/`)
    - Add nothing to `dependencies`
    - Run `npm install`
    - _Requirements: 13.2, 13.4, 13.5, 13.6_
  - [x] 10.2 Create `demo-harness/scripts/seed-fixture.ts` and refactor the seed script to use it
    - Data-only module with NO imports: `SeedProduct` interface (`id`, `name`, `price`, `stock`) and `SEEDED_PRODUCTS: readonly SeedProduct[]` with at least 5 products (`prod-001`, `prod-002`, ...), each with non-empty `name`, `price > 0`, integer `stock >= 0`
    - Move the product data out of `prisma/seed.ts`; `seed.ts` imports `SEEDED_PRODUCTS` and upserts from it (keep its `DIRECT_URL` adapter, order seeding, stdout count, and non-zero exit on failure). Derive seeded orders' `productId`/`totalPrice` from the fixture so no product id, price, or stock literal remains in `seed.ts`
    - _Requirements: 5.1, 5.2, 13.3, 13.6_

- [x] 11. Implement the Load_Generator core (`src/lib/loadgen-core.ts`)
  - [x] 11.1 Create types, constants, and `parseConfig`
    - Export `Route`, `OutcomeStatus`, `LoadGenConfig`, `PlannedRequest`, `Outcome`, `RunSummary`, `RunnerDeps`, and constants `RUN_WINDOW_MS = 50_000`, `MAX_IN_FLIGHT = 3`, `REQUEST_TIMEOUT_MS = 4_000`
    - `parseConfig(env)`: error if `BASE_URL` missing/empty; `CHECKOUT_PER_MIN` / `CATALOG_PER_MIN` default to 20 / 30 only when `undefined`; a set value is valid only if it matches `^\d+$` and is a safe integer (`0` valid; empty, `-1`, `1.5`, `abc`, `1e2` invalid); collect all errors into one message
    - Document in a code comment that both counts are requests per Invocation, which is also per minute because the Scheduler fires once a minute; never scale them by the Run_Window
    - Use only Node built-ins; no new runtime dependencies and no AWS SDK import
    - _Requirements: 11.3, 11.4, 11.5, 11.6, 11.12, 11.13, 11.14_
  - [x] 11.2 Implement `buildSchedule`, `percentile`, and `summarize`
    - `buildSchedule(config)`: per route with count `n > 0`, request `i` has `offsetMs = i * RUN_WINDOW_MS / n`; merge and sort by `offsetMs` with catalog first on ties; checkout `productId` round-robin from `SEEDED_PRODUCTS` (import `../../scripts/seed-fixture`); count `0` yields none
    - `percentile(sorted, p)`: nearest-rank `v[ceil(p/100 * n) - 1]`, `null` for empty
    - `summarize(config, outcomes, elapsedMs)`: `type: "loadgen_summary"`, `runWindowMs`, `elapsedMs`, `planned`, `counts[route][statusKey]` (HTTP status string, `"error"`, `"timeout"`, `"cut"`), `p50`/`p99` over outcomes with `completed: true` only (`null` when none); both routes always present; `summarize(null, [], 0)` yields an empty summary
    - _Requirements: 11.2, 11.5, 11.7, 12.1, 12.2, 12.3, 12.4_
  - [x] 11.3 Implement `runLoad(config, deps)` with injected `fetch`, `now`, `sleep`
    - One window `AbortController` aborted at `RUN_WINDOW_MS`; start requests in schedule order, sleeping until each `offsetMs`; at most 3 in flight (wait for a free slot, start late rather than skip); never start a request at or after the window end
    - Abort the window controller at `RUN_WINDOW_MS` with a dedicated sentinel reason (`Error("run window ended")`)
    - Per-request signal is `AbortSignal.any([windowSignal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])`; when `fetch` rejects, classify by the combined signal's `reason` (the source that aborted first): `TimeoutError` → `"timeout"` (real 4 s timeout), the window sentinel → `"cut"` (still in flight when the window ended), any other rejection → `"error"`; any HTTP response is recorded as its status with `completed: true` (non-2xx are outcomes, not exceptions). `"error"`, `"timeout"`, and `"cut"` all have `completed: false`
    - Checkout requests send `POST` JSON `{ productId, quantity: 1 }`; catalog sends `GET`; all requests go through the injected `fetch` to `BASE_URL` only (no AWS SDK, no direct Lambda invoke)
    - Never retry; a non-2xx status (including any 4xx) is recorded under its status like any other outcome
    - Never throw: wrap each request in try/catch; return exactly one `Outcome` per started request; resolve before 55 s
    - _Requirements: 11.1, 11.2, 11.8, 11.9, 11.10, 11.11, 11.14, 11.15, 12.2, 12.5_

- [x] 12. Implement the Load_Generator Lambda entry point
  - [x] 12.1 Create `demo-harness/src/loadgen.ts`
    - `export const handler = async (): Promise<void>`; ignore the event payload
    - Call `parseConfig(process.env)`; on error `console.error` the message, log `summarize(null, [], 0)` as the single Run_Summary, send no requests, return normally
    - Otherwise call `runLoad` with real `fetch`, `Date.now`, and a `setTimeout`-based sleep that honors the abort signal; `console.log(JSON.stringify(summarize(...)))` exactly once
    - Use `try/finally` so exactly one summary line is logged even on unexpected errors, and the handler never throws
    - _Requirements: 11.1, 11.6, 12.1, 12.5_

- [x] 13. Implement the Reset_Script
  - [x] 13.1 Create `demo-harness/scripts/reset.ts` (dry-run by default)
    - Pure helpers, no I/O: `parseArgs(argv)` (accepts no argument or exactly `--yes`; anything else is an error), `hostOf(connectionString)` (`new URL(...).hostname`, `null` if unparseable), `diffStock(fixture, current)` (fixture products whose current `stock` differs, as `{ id, from, to }`)
    - `planReset(prisma, fixture)`: read-only; `order.count()` plus `product.findMany` on the fixture ids; returns `{ ordersToDelete, stockChanges }`. Fixture products absent from the table are skipped, never created
    - `applyReset(prisma, fixture)`: one `prisma.$transaction`: `order.deleteMany({})` (keep `count`), then per fixture product `product.updateMany({ where: { id, NOT: { stock } }, data: { stock } })` summing `count`; write only `stock`
    - Main block, in this order and before any database client exists: (1) `parseArgs`, on error print usage to stderr and exit non-zero; (2) read `process.env.DIRECT_URL` only (never `DATABASE_URL`), if missing or empty print an error to stderr and exit non-zero; (3) `hostOf`, on `null` print a generic error (never the string) and exit non-zero; (4) create the `PrismaPg` adapter and `PrismaClient` on `DIRECT_URL` (not `src/lib/db.ts`)
    - Without `--yes`: call `planReset` only and print `DRY RUN: no changes made.`, `Database host: <host>`, `Orders that would be deleted: <n>`, `Products whose stock would be reset: <m>` with one `<id>: <from> -> <to>` line each, and `Run again with --yes to apply.`; exit 0. No write call is reachable on this path
    - With `--yes`: call `applyReset`, print `Database host: <host>` and `Deleted <n> orders, restored stock on <m> products`; exit 0
    - On any error print the error message only (never the connection string) to stderr and exit non-zero; always `$disconnect()`
    - Do not edit `prisma/seed.ts` or the Seed_Fixture; `SEEDED_PRODUCTS` is imported from `scripts/seed-fixture.ts`
    - _Requirements: 13.3, 13.4, 13.5, 13.7, 13.8, 13.9, 13.10, 13.11, 13.12, 13.13, 13.14_

- [x] 14. Configure the Load_Generator build
  - [x] 14.1 Update `demo-harness/esbuild.config.mjs` with a separate Load_Generator build
    - Add a second esbuild call: entry `src/loadgen.ts`, `format: "esm"`, `platform: "node"`, `target: "node22"`, `bundle: true`, `outfile: "dist/loadgen.mjs"`, nothing external (bundles `scripts/seed-fixture.ts`)
    - Leave the existing catalog/checkout build call unchanged (ESM, `outExtension` `.mjs`, `createRequire` banner, `@aws-sdk/client-ssm` external); do not copy its banner or externals into the loadgen call. `npm run build` produces `dist/catalog.mjs`, `dist/checkout.mjs`, and `dist/loadgen.mjs`
    - _Requirements: 13.1, 8.4, 8.5_

- [x] 15. Final verification for the Load_Generator work
  - [x] 15.1 Verify type-check and bundle output
    - Run `npx tsc --noEmit` (strict) and confirm it covers `src/`, `scripts/`, and `prisma/seed.ts`
    - Run `npm run build` and confirm `dist/loadgen.mjs` exists as a separate ESM bundle alongside the two existing bundles `dist/catalog.mjs` and `dist/checkout.mjs`, and that the two existing bundles still build with the same settings (the esbuild call for them is unchanged in `git diff`)
    - Confirm `package.json` `dependencies` did not grow because of the Load_Generator, and that `dist/loadgen.mjs` contains no `@aws-sdk` import
    - Run the two Reset_Script refusals, which need no database: `npm run reset -- --bogus` must exit non-zero with a usage message, and `DIRECT_URL= npm run reset` must exit non-zero with an error. Do not run `npm run reset` with a real `DIRECT_URL` or with `--yes` without asking the user first
    - Run `git diff --stat` and confirm `src/catalog.ts`, `src/checkout.ts`, `prisma/schema.prisma`, and `prisma/seed.ts` are unchanged
    - Ensure the checks pass, ask the user if questions arise.
    - _Requirements: 11.12, 11.14, 13.1, 13.2, 13.5, 13.6, 13.12, 13.13, 13.14_

## Notes

- **No tests for Requirements 11 to 13.** The user decided the Load_Generator, Seed_Fixture, and Reset_Script work (tasks 10 to 15) needs no automated tests. Like tasks 1 to 9, it is verified only by `npx tsc --noEmit` and `npm run build` (tasks 9.1 and 15.1).
- **Requirement 14 is fulfilled by the design doc**, not by code. The "Load_Generator deliverables" section of `design.md` lists env vars with defaults, the `dist/loadgen.mjs` bundle path, Scheduler needs (`rate(1 minute)`, target ARN, `lambda:InvokeFunction` on the Scheduler's role, schedule DISABLED by default via `loadgen_enabled = false` and enabled only for M2 tests and drills, schedule name output), and Lambda needs (timeout of at least 60 s, reserved concurrency 1, logs-only IAM). No implementation task is needed, and no Terraform or `infra/` file is edited; the Scheduler, Lambda resources, and permissions are asks for Claude Code.
- **No tasks touch M1.** M1 is deployed and baselined. No task in this plan changes `src/catalog.ts`, `src/checkout.ts`, `prisma/schema.prisma`, `prisma/seed.ts`, or the Seed_Fixture data (Requirement 13.14). Task 10.2 is already done: `seed.ts` imports `SEEDED_PRODUCTS` from `scripts/seed-fixture.ts`, so Requirement 13.3 holds with no further change.
- **Checkout does not check stock.** The deployed Checkout_Handler never reads or changes `stock`, so there is no out-of-stock response and no stock-sizing rule for the Seed_Fixture. The Load_Generator treats every status the same way. Reset still restores `stock` to fixture values.
- **Reset safety.** `npm run reset` is a dry-run. Only `npm run reset -- --yes` deletes orders and resets stock, and it reads `DIRECT_URL` only.
- **No new runtime dependencies.** The Load_Generator uses Node 22 built-in `fetch`, `AbortController`, and `AbortSignal.timeout`, and nothing is added to `dependencies` (Requirement 11.12). No test packages are added.
- **Requirement 10 is fulfilled by the design doc**, not by code. It enumerates environment variables (`DATABASE_URL`, `DIRECT_URL`, `FAULT_FLAG_PARAM`, `SUPABASE_DB_HOST`, `AWS_REGION`), IAM permissions (`ssm:GetParameter` on the fault flag parameter for the checkout role; `AWSLambdaBasicExecutionRole` for both), and bundle paths (`demo-harness/dist/catalog.mjs`, `demo-harness/dist/checkout.mjs`), and states Terraform/`infra/` are out of scope. No implementation task is needed for it.
- **CloudWatch observability (Requirement 6) needs no custom code.** Lambda emits `AWS/Lambda` `Invocations` and `Duration` automatically. Handlers return 5xx responses normally rather than throwing, because the drill's 5xx alarm watches the API Gateway `5xx` metric, not the Lambda `Errors` metric.
- **Design deviation from Requirement 8.1:** the requirement specifies `connection_limit=1` and `pgbouncer=true` as URL parameters, but those are Prisma 6 concepts not used in Prisma 7. The design instead sets `max: 1`, `connectionTimeoutMillis: 2000`, and `query_timeout: 2000` on the `PrismaPg` adapter, achieving the same single-connection-per-warm-container intent. The implementation follows the design; the owner may want to update Requirement 8.1's wording.
- **`SUPABASE_DB_HOST` is required for checkout** because the transaction pooler host in `DATABASE_URL` differs from the direct database host used in the `db-timeout` error string; it cannot be inferred from the connection string.
- **Commit trailer:** `Agent: kiro`.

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
