# Implementation Plan: demo-harness (M1 Target App)

## Overview

The demo-harness target app is a small e-commerce API: two Lambda functions (`GET /catalog`, `POST /checkout`) behind an API Gateway HTTP API, reading and writing Supabase Postgres through Prisma 7. Everything lives under `demo-harness/` and imports nothing from `services/`, `web/`, `firmware/`, or `mcp/`. A fault switch (JSON flag in SSM, checkout-only, fail-open) lets a drill operator degrade checkout so CloudWatch alarms fire without touching the deployment or FIS.

The implementation is built bottom-up: project scaffold and dependencies first, then the Prisma schema and generated client, then the shared library modules and seed script, then the two Lambda handlers, then the per-handler esbuild config, and finally a build verification checkpoint. There are no tests in this spec; the only verification is `npx tsc --noEmit` (TypeScript strict) and `npm run build` producing `dist/catalog.js` and `dist/checkout.js`.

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
    - Two entry points: `src/catalog.ts` → `dist/catalog.js` and `src/checkout.ts` → `dist/checkout.js`
    - `format: "esm"`, `platform: "node"`, `target: "node22"`, `bundle: true`, `outdir: "dist"`
    - Mark `@aws-sdk/client-ssm` as `external` (provided by the Lambda runtime); bundle `pg`, `@prisma/adapter-pg`, and the generated Prisma client in
    - `npm run build` produces both bundles in a single invocation
    - _Requirements: 7.1, 8.4, 8.5_

- [x] 9. Final build verification
  - [x] 9.1 Verify type-check and bundle output
    - Run `npx tsc --noEmit` and confirm it passes under TypeScript strict mode
    - Run `npm run build` and confirm `demo-harness/dist/catalog.js` and `demo-harness/dist/checkout.js` exist as valid ESM bundles targeting Node 22
    - _Requirements: 7.2, 8.4, 8.5_

## Notes

- **No tests in this spec.** The design has no Correctness Properties section, so there are no property-based test sub-tasks and no unit test sub-tasks. The only verification is `npx tsc --noEmit` and `npm run build` (task 9.1).
- **Requirement 10 is fulfilled by the design doc**, not by code. It enumerates environment variables (`DATABASE_URL`, `DIRECT_URL`, `FAULT_FLAG_PARAM`, `SUPABASE_DB_HOST`, `AWS_REGION`), IAM permissions (`ssm:GetParameter` on the fault flag parameter for the checkout role; `AWSLambdaBasicExecutionRole` for both), and bundle paths (`demo-harness/dist/catalog.js`, `demo-harness/dist/checkout.js`), and states Terraform/`infra/` are out of scope. No implementation task is needed for it.
- **CloudWatch observability (Requirement 6) needs no custom code.** Lambda emits `AWS/Lambda` `Invocations` and `Duration` automatically. Handlers return 5xx responses normally rather than throwing, because the drill's 5xx alarm watches the API Gateway `5xx` metric, not the Lambda `Errors` metric.
- **Design deviation from Requirement 7.4:** the requirement names `src/seed.ts`, but the design (and Prisma's `db seed` convention) places the seed script at `demo-harness/prisma/seed.ts`. The implementation follows the design; the owner may want to update Requirement 7.4's path.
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
    { "id": 6, "tasks": ["9.1"] }
  ]
}
```
