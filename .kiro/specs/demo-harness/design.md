# Design Document — demo-harness (M1 Target App)

## Overview

The demo-harness target app is the observable workload the Sirenus Nightmare Drill breaks. It is a small e-commerce API: two AWS Lambda functions behind an API Gateway HTTP API, reading and writing Supabase Postgres through Prisma 7. A fault switch — a JSON flag in SSM Parameter Store — lets a drill operator degrade the checkout path so CloudWatch alarms fire, without touching the Lambda deployment or AWS FIS, and without breaking Supabase itself.

The app lives entirely under `demo-harness/`. It imports nothing from `services/`, `web/`, `firmware/`, or `mcp/`. Deleting it leaves the Sirenus core deployable and still accepting fake events; that boundary is what makes the core a real tool rather than a demo. The contract (`contracts/incident-event`) is the core's seam — this app never emits or consumes it. It is purely a prop that produces CloudWatch signals.

This spec delivers code only. Kiro writes no Terraform; the demo infrastructure (API Gateway, Lambdas, SSM parameter, IAM roles, CloudWatch alarms) is provisioned separately by Claude Code under `infra/demo/`. Requirement 10 is satisfied by this document enumerating the environment variables, IAM permissions, and bundle paths the code depends on, and by stating that Terraform/infra is out of scope for this spec.

### Key design decisions

- **Prisma 7 with `prisma-client` generator and `@prisma/adapter-pg`.** Prisma 7 uses the `prisma-client` generator with a required `output` directory, no `url` or `directUrl` in `schema.prisma`, and a `prisma.config.ts` file that points the Prisma CLI (migrate, seed) at the direct connection (`DIRECT_URL`). At runtime, the Lambda handlers create a `PrismaClient` with a `PrismaPg` adapter that uses the transaction pooler `DATABASE_URL`. No Rust query-engine binary, no `engineType`, no `previewFeatures`, no `binaryTargets` — Prisma 7 ships no native binary by default.
- **Connection pool settings on the `pg` pool, not URL params.** The `PrismaPg` adapter is configured with `max: 1` (one connection per warm Lambda container), `connectionTimeoutMillis: 2000` (2 s to acquire), and `query_timeout: 2000` (2 s per query, matching the requirements' DB timeout). No `pgbouncer=true` or `connection_limit=1` URL parameters — those were Prisma 6 concepts and are not used in Prisma 7.
- **One Prisma client, reused across warm starts.** The client is instantiated at module scope, outside the handler, so a warm container reuses its `pg` pool. We do not call `$disconnect()` per request.
- **Fault switch is checkout-only and fail-open.** Only the checkout handler reads the SSM fault flag, caches it in memory for 5 s, and ignores it (process normally) when it is missing, invalid, or past its `until` timestamp. If the SSM read itself fails, it caches a "no flag" sentinel for 5 s so it never retries SSM on every request. The catalog handler never imports the fault module.
- **Faults are simulated, not real.** `db-timeout` waits 3000 ms then returns 500 with a realistic Postgres timeout error string; `error` returns 500 immediately; `latency` waits `latencyMs` then runs normally. None of these query the database (FIS cannot touch Supabase, so DB faults are faked at the Lambda layer).
- **Metrics come for free; we do not throw to inflate `Errors`.** Lambda emits `AWS/Lambda` `Invocations` and `Duration` automatically. The drill's 5xx alarm watches the API Gateway `5xx` metric, not the Lambda `Errors` metric, so handlers return 5xx responses normally rather than throwing.
- **Per-handler esbuild bundles.** Each handler builds to its own CJS bundle under `demo-harness/dist/`, with `@aws-sdk/client-ssm` marked external (provided by the Lambda runtime) and everything else bundled in.

## Architecture

```mermaid
flowchart LR
  subgraph Infra["infra/demo — Claude Code, out of scope"]
    EB[EventBridge Scheduler]
    GenL["load-gen Lambda"]
    APIGW["API Gateway HTTP API"]
    SSM[("SSM Parameter Store")]
    CW5xx["CloudWatch alarms"]
  end
  EB --> GenL
  GenL -->|"HTTP"| APIGW

  subgraph Demo["demo-harness/ — this spec"]
    Catalog["catalog Lambda\nGET /catalog"]
    Checkout["checkout Lambda\nPOST /checkout"]
  end

  APIGW -->|"GET /catalog"| Catalog
  APIGW -->|"POST /checkout"| Checkout
  Checkout -->|"ssm:GetParameter (5s cache)"| SSM
  Catalog -->|"Prisma read"| DB
  Checkout -->|"Prisma read/write"| DB

  subgraph Supa["Supabase Postgres (external)"]
    DB[("products / orders")]
  end

  Checkout --> CW["CloudWatch AWS/Lambda\nInvocations + Duration (auto)"]
  Catalog --> CW
```

A healthy checkout request flows: API Gateway proxy event → `checkout` handler → validate body → read cached fault flag (SSM only if cache cold) → no fault → Prisma writes one order → HTTP 201 with the order → one structured JSON log line. A faulted request branches at the fault check: `db-timeout`/`error` short-circuit to a 500 without touching the DB; `latency` waits then continues to the normal path. The catalog path never reads SSM and never faults.

```mermaid
sequenceDiagram
  participant GW as API Gateway
  participant CO as checkout handler
  participant FF as fault-flag module
  participant SSM as SSM Parameter Store
  participant DB as Supabase (Prisma)
  GW->>CO: POST /checkout {productId, quantity}
  CO->>FF: getFaultFlag()
  alt cache cold (>5s or never)
    FF->>SSM: GetParameter(FAULT_FLAG_PARAM)
    SSM-->>FF: JSON flag (or error)
    FF-->>CO: FaultFlag | null
  else cache warm
    FF-->>CO: cached flag
  end
  alt flag valid, not expired, draw < rate
    CO-->>CO: apply fault (wait/return 500)
  else no fault
    CO->>DB: create order (Prisma)
    DB-->>CO: order row
    CO-->>GW: 201 + order
  end
  CO-->>CO: one structured log line
```

## Components and Interfaces

All source lives under `demo-harness/`:

```text
demo-harness/
  package.json
  tsconfig.json
  prisma.config.ts            # Prisma CLI config (migrate, seed) — uses DIRECT_URL
  esbuild.config.mjs          # per-handler bundling
  prisma/
    schema.prisma             # Prisma 7: no url/directUrl, generator prisma-client
    seed.ts                    # fixture upsert (run via prisma db seed)
  src/
    generated/prisma/         # prisma generate output (gitignored)
    lib/
      db.ts                   # PrismaClient singleton (PrismaPg adapter)
      fault-flag.ts           # SSM read + 5s cache + decision
      logger.ts               # one structured JSON line per request
      http.ts                 # response helpers (json/error/timeout)
    catalog.ts                # GET /catalog handler
    checkout.ts               # POST /checkout handler
  dist/                       # build output (gitignored)
    catalog.js
    checkout.js
```

### `prisma/schema.prisma`

```prisma
generator client {
  provider = "prisma-client"
  output   = "../src/generated/prisma"
}

datasource db {
  provider = "postgresql"
}

model Product {
  id     String  @id @default(cuid())
  name   String
  price  Float
  stock  Int
  orders Order[]

  @@map("products")
}

model Order {
  id         String   @id @default(cuid())
  productId  String
  quantity   Int
  totalPrice Float
  createdAt  DateTime @default(now())
  product    Product  @relation(fields: [productId], references: [id])

  @@map("orders")
}
```

No `url` or `directUrl` in the schema — Prisma 7 moves these into `prisma.config.ts` (CLI) and the runtime adapter (Lambda). No `engineType` or `previewFeatures`.

### `prisma.config.ts`

```ts
import "dotenv/config";
import { defineConfig, env } from "prisma/config";

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    path: "prisma/migrations",
  },
  datasource: {
    url: env("DIRECT_URL"),
  },
});
```

The Prisma CLI (migrate, seed, db pull) reads the direct/session connection string from `DIRECT_URL` via this config. At runtime, the Lambda handlers use a `PrismaPg` adapter with the transaction pooler `DATABASE_URL` instead.

### `db.ts` — Prisma client singleton

```ts
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "./generated/prisma/client";

const adapter = new PrismaPg({
  connectionString: process.env.DATABASE_URL!,
  max: 1,                        // one connection per warm Lambda container
  connectionTimeoutMillis: 2000, // 2 s to acquire a connection
  query_timeout: 2000,           // 2 s per query (matches requirements DB timeout)
});

export const prisma = new PrismaClient({ adapter });
```

Instantiated at module scope, so warm invocations reuse one client and one `pg` pool. We never call `$disconnect()` per request; the Lambda process lifecycle owns the connection. The `max: 1` pool size and the Supabase transaction pooler keep the server-side connection count bounded. A query that exceeds 2 s rejects into the handler's 503 path rather than hanging.

### `catalog.ts` — Catalog_Handler

```ts
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
export const handler = async (
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyResultV2>;
```

Reads all `Product` rows via the shared Prisma client, maps each to `{ id, name, price, stock }`, and returns `200` with a JSON array (empty array `[]` when the table is empty). Never imports the fault module, so `faultMode` in its log line is always `null`. On a DB timeout (query exceeds 2 s `query_timeout`) it returns `503` with `{ "message": "..." }`.

### `checkout.ts` — Checkout_Handler

```ts
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
export const handler = async (
  event: APIGatewayProxyEventV2,
): Promise<APIGatewayProxyResultV2>;
```

Pipeline: parse body → validate (`productId` non-empty string; `quantity` positive integer in 1..1000) → consult the fault module → apply a fault or proceed → if proceeding, look up the product (404 if missing), compute `totalPrice = round(price * quantity, 2)`, insert one `Order`, return `201` with `{ id, productId, quantity, totalPrice, createdAt }`. Exactly one structured log line is emitted per request, carrying the active `faultMode` (or `null`) and the db-timeout `error` string when applicable.

### `fault-flag.ts` — fault switch

```ts
export type FaultMode = "db-timeout" | "error" | "latency";
export interface FaultFlag {
  mode: FaultMode;
  rate: number;        // 0..1
  latencyMs?: number;  // for "latency" mode
  until: string;       // ISO-8601 expiry
}

// Reads SSM (cached 5s). Returns null for missing/invalid/expired/read-failure.
export function getFaultFlag(): Promise<FaultFlag | null>;

// Pure decision given a flag, the current time, and a random draw in [0,1).
export function decideFault(
  flag: FaultFlag | null,
  now: number,
  draw: number,
): { faulted: boolean; mode: FaultMode };
```

The SSM read uses `@aws-sdk/client-ssm` `GetParameterCommand` against the parameter named by `FAULT_FLAG_PARAM`. The parsed flag is held in a module-level cache with the read timestamp; `getFaultFlag` re-reads only when the cache is older than 5 s. On any SSM error or JSON parse error it caches a "no flag" sentinel for 5 s and logs a warning to stdout, so a broken SSM never causes per-request retries or customer-visible failure. `until` is compared to the current time; a flag at or past `until` is treated as `null`. The decision is split into a pure `decideFault` and the side-effecting `getFaultFlag`.

### `logger.ts` — structured request logging

```ts
export interface RequestLog {
  route: string;            // "/catalog" | "/checkout"
  status: number;
  latencyMs: number;
  faultMode: FaultMode | null;
  requestId: string;        // from the API Gateway request context
  error?: string;
}
export function logRequest(entry: RequestLog): void;
```

Emits exactly one line per request via `console.log(JSON.stringify(entry))`. `faultMode` is `null` when no fault was applied (always `null` for catalog) and the active mode otherwise. The `error` field is present only when a fault produced an error message (notably the `db-timeout` Postgres timeout string).

### `prisma/seed.ts` — Seed_Script

Lives under `demo-harness/prisma/seed.ts` and is run via `npx prisma db seed`. It imports `dotenv/config` at the top to load environment variables from `.env`, then creates its own `PrismaClient` with a `PrismaPg` adapter using `DIRECT_URL` (the direct/session connection, not the transaction pooler). It does not import or reuse `src/lib/db.ts`, which is wired to `DATABASE_URL` for the Lambda runtime.

```ts
import "dotenv/config";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";

const adapter = new PrismaPg({ connectionString: process.env.DIRECT_URL! });
const prisma = new PrismaClient({ adapter });
```

It upserts at least five `Product` rows using fixed ids `prod-001`, `prod-002`, … as the upsert key, each with a non-empty `name`, `price > 0`, and `stock >= 0`. Re-running overwrites `name`, `price`, and `stock` for an existing id rather than inserting a duplicate. On success it prints the count of rows written to stdout; on DB failure it prints an error to stderr and exits non-zero.

### Build (`esbuild.config.mjs`)

Two entry points (`src/catalog.ts`, `src/checkout.ts`), `format: "cjs"`, `platform: "node"`, `target: "node22"`. `@aws-sdk/client-ssm` is marked `external` (provided by the Lambda runtime, which keeps bundles small and avoids SDK version drift); `pg`, `@prisma/adapter-pg`, and the generated Prisma client are bundled in. A single `npm run build` produces `dist/catalog.js` and `dist/checkout.js`. `pg` is an explicit `dependency` in `package.json` (it is only a peer dep of `@prisma/adapter-pg` and esbuild will otherwise strip it — see issue prisma/prisma#27506).

## Data Models

### Database models (Prisma)

| Model | Table | Fields |
| --- | --- | --- |
| `Product` | `products` | `id` String `@id` cuid, `name` String, `price` Float, `stock` Int |
| `Order` | `orders` | `id` String `@id` cuid, `productId` String, `quantity` Int, `totalPrice` Float, `createdAt` DateTime default `now()` |

`Order.productId` references `Product.id` via the `product` relation; both models use `@@map` to map to lowercase table names.

### Fault flag (SSM value)

```json
{ "mode": "db-timeout", "rate": 0.5, "latencyMs": 2500, "until": "2026-11-04T20:00:00Z" }
```

`mode` ∈ `"db-timeout" | "error" | "latency"`; `rate` ∈ `[0,1]` (the probability a request is faulted); `latencyMs` is optional and only meaningful for `latency`; `until` is an ISO-8601 expiry after which the flag is ignored. The handler treats any field that fails to parse or satisfy these constraints as "no flag".

### HTTP request/response shapes

Catalog item (response element):

```json
{ "id": "prod-001", "name": "Widget", "price": 9.99, "stock": 42 }
```

Checkout request body:

```json
{ "productId": "prod-001", "quantity": 3 }
```

Checkout response (`201`):

```json
{ "id": "clx...", "productId": "prod-001", "quantity": 3, "totalPrice": 29.97, "createdAt": "2026-11-04T19:45:00.000Z" }
```

Error object (`400` / `404` / `500` / `503`):

```json
{ "message": "quantity must be a positive integer between 1 and 1000" }
```

`totalPrice` is computed as `price * quantity` rounded to two decimal places (round half up).

### Structured log line

```json
{ "route": "/checkout", "status": 500, "latencyMs": 3001, "faultMode": "db-timeout", "requestId": "a1b2c3...", "error": "Postgres connection timeout (db.abcd.supabase.co:5432)" }
```

For a healthy request `faultMode` is `null` and `error` is omitted. The db-timeout `error` host is taken from the required `SUPABASE_DB_HOST` env var, which holds the database host (e.g. `db.abcd.supabase.co`). This is required because the transaction pooler host (used by `DATABASE_URL`) is different from the direct database host — the pooler uses `aws-0-pooler.p00.supabase.co` style hostnames, not `db.<ref>.supabase.co`.

## Error Handling

Status code map:

| Condition | Status | Body | Notes |
| --- | --- | --- | --- |
| `GET /catalog` success | 200 | `[{...}]` or `[]` | never faulted |
| `POST /checkout` success | 201 | `{id, productId, quantity, totalPrice, createdAt}` | `totalPrice` rounded 2dp |
| Invalid body (missing/empty `productId`, or `quantity` not a positive int in 1..1000) | 400 | `{ "message": ... }` | validated before any DB or SSM call |
| Unknown `productId` | 404 | `{ "message": ... }` | looked up only when not faulted |
| DB connection or timeout error (pg/Prisma) | 503 | `{ "message": ... }` | applies to both handlers; covers connection failures and query timeouts (`connectionTimeoutMillis`, `query_timeout`) |
| Fault `db-timeout` selected | 500 | `{ "message": ... }` | waits 3000 ms; does not query DB; logs the Postgres timeout `error` string |
| Fault `error` selected | 500 | `{ "message": ... }` | returns immediately; does not query DB |
| Any other unexpected exception (non-DB) | 500 | `{ "message": "internal error" }` | caught at the top of the handler; logged with the exception message |

Guiding rules:

- **Never throw to drive `Errors`.** Faults and validation failures return 5xx/4xx responses; the handler catches its own errors — pg/Prisma connection or timeout errors return 503, any other exception returns 500. The drill's 5xx alarm watches the API Gateway `5xx` metric, so we must not throw to bump the Lambda `Errors` metric.
- **Fail open on fault config.** A missing, malformed, expired, or unreadable fault flag always means "process normally." SSM read failure caches a no-flag sentinel for 5 s and logs a warning; it never surfaces to the caller.
- **One log line per request.** Every path — including errors and faults — emits exactly one structured log line (with `status` and `faultMode` set) and returns exactly one response.
- **No connection leaks.** The Prisma client is a module singleton; handlers never `connect`/`disconnect` per request. `pg` uses `max: 1` and the Supabase transaction pooler, so one warm container holds one pooled server connection.

## Build Verification

This spec does not include tests. The only verification steps are:

1. `npx tsc --noEmit` passes under TypeScript strict mode.
2. `npm run build` produces `demo-harness/dist/catalog.js` and `demo-harness/dist/checkout.js`, both valid CJS bundles targeting Node 22.

## Design Doc Deliverables

Fulfills Requirement 10.

### Environment variables

| Env var | Used by | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Catalog (runtime), Checkout (runtime) | Transaction pooler connection string (Supabase pooler, port 6543). Used by the `PrismaPg` adapter at runtime. Required. |
| `DIRECT_URL` | `prisma.config.ts` (CLI: migrate, seed) | Direct/session connection string (Supabase direct, port 5432). Used by the Prisma CLI for migrations and seeding. Required for local/CI. |
| `FAULT_FLAG_PARAM` | Checkout only | SSM parameter name holding the JSON fault flag. Required for checkout. |
| `SUPABASE_DB_HOST` | Checkout only | The database host (e.g. `db.abcd.supabase.co`) used to build the `db-timeout` log `error` string. Required — the transaction pooler host in `DATABASE_URL` differs from the direct database host, so it cannot be inferred from the connection string. |
| `AWS_REGION` | Checkout (SSM client) | Auto-injected by the Lambda runtime; not configured by code. |

### IAM permissions

| Principal | Permission | Resource |
| --- | --- | --- |
| Checkout Lambda role | `ssm:GetParameter` | `arn:aws:ssm:<region>:<account>:parameter/<FAULT_FLAG_PARAM value>` (scoped to that one parameter) |
| Both Lambda roles | `AWSLambdaBasicExecutionRole` | CloudWatch Logs (auto) |

No VPC or additional permissions are required: Supabase is reached over the public internet, and Lambda emits `Invocations`/`Duration` with no custom config. The catalog role needs no SSM access at all.

### Bundle paths

| Handler | Bundle |
| --- | --- |
| Catalog_Handler | `demo-harness/dist/catalog.js` |
| Checkout_Handler | `demo-harness/dist/checkout.js` |

Both are esbuild CJS bundles targeting Node 22, with `@aws-sdk/client-ssm` external. The seed script lives at `demo-harness/prisma/seed.ts` and is run via `npx prisma db seed`; it is not bundled into `dist/`.

### Terraform / infra

**Terraform and `infra/` are out of scope for this spec.** This spec delivers code under `demo-harness/` only; Kiro does not edit Terraform. The demo infrastructure (API Gateway HTTP API, the two Lambda functions, the SSM fault-flag parameter, the IAM roles above, env-var wiring, and the CloudWatch alarms) is provisioned separately by Claude Code under `infra/demo/`.

For Claude Code's awareness, the code assumes:
- An API Gateway HTTP API with proxy integrations to the two Lambda bundles.
- Both Lambdas on the `nodejs22.x` runtime.
- The checkout Lambda's role granted the SSM permission above.
- The env vars above wired to the respective functions.
- **Checkout Lambda timeout ≈ 5 s.** The `db-timeout` fault mode waits 3000 ms before responding, so the function timeout must accommodate this plus a safety margin. A 5 s timeout ensures the fault completes without the Lambda being killed mid-wait. The catalog Lambda can use the default timeout.

## Design Decisions

### Prisma 7 with `prisma-client` generator and `@prisma/adapter-pg`

Chosen for Prisma 7+ compatibility. The `prisma-client` generator with a required `output` directory is the Prisma 7 way — no `url`/`directUrl` in `schema.prisma`, no `engineType`, no `previewFeatures`. Connection configuration is split: `prisma.config.ts` points the CLI at the direct connection (`DIRECT_URL`) for migrations and seeding; the runtime `PrismaPg` adapter uses the transaction pooler (`DATABASE_URL`). This cleanly separates CLI and runtime concerns and avoids the `binaryTargets` guessing game entirely, since Prisma 7 ships no native binary by default.

### Connection pool on the `pg` pool

Pool size (`max: 1`), connect timeout (`connectionTimeoutMillis: 2000`), and query timeout (`query_timeout: 2000`) are configured on the `PrismaPg` adapter constructor, which passes them to the underlying `pg` Pool. These are not URL parameters in Prisma 7 — the old `connection_limit` and `pgbouncer=true` URL params were Prisma 6 concepts. The `max: 1` setting ensures one warm Lambda container holds one pooled connection, which is the correct model for serverless with an external pooler.

### Fault flag as SSM JSON, checkout-only, fail-open

SSM Parameter Store is the project's standard for non-secret config. A 5 s in-memory cache (module-level timestamp) avoids an SSM call per request and naturally bounds staleness during a drill. Fail-open semantics (missing/invalid/expired/read-error → process normally) keep the demo available even if the flag is misconfigured, and the "no flag" sentinel on read failure prevents a per-request SSM retry storm. Restricting the switch to checkout keeps the catalog path a stable, always-healthy read for baseline comparison.

### Faults simulated at the Lambda layer

FIS cannot reach Supabase, and the project rule is that DB faults are faked at the Lambda layer. `db-timeout`/`error`/`latency` are implemented as waits and short-circuit returns, never real DB operations, so a drill never corrupts data and is fully repeatable.

### HTTP API (not REST API), proxy integration

An API Gateway HTTP API with Lambda proxy integration is the simplest path to per-request `{statusCode, body, headers}` control, which the handlers need for 400/404/500/503. It is cheaper and lower-config than a REST API and is sufficient for two routes. This is an infra assumption for Claude Code; no Terraform is written here.
