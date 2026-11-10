# Design Document — demo-harness (M1 Target App)

## Overview

The demo-harness target app is the observable workload the Sirenus Nightmare Drill breaks. It is a small e-commerce API: two AWS Lambda functions behind an API Gateway HTTP API, reading and writing Supabase Postgres through Prisma 7. A fault switch — a JSON flag in SSM Parameter Store — lets a drill operator degrade the checkout path so CloudWatch alarms fire, without touching the Lambda deployment or AWS FIS, and without breaking Supabase itself.

The app lives entirely under `demo-harness/`. It imports nothing from `services/`, `web/`, `firmware/`, or `mcp/`. Deleting it leaves the Sirenus core deployable and still accepting fake events; that boundary is what makes the core a real tool rather than a demo. The contract (`contracts/incident-event`) is the core's seam — this app never emits or consumes it. It is purely a prop that produces CloudWatch signals.

Two further pieces keep the drill repeatable. A **Load_Generator** Lambda, invoked once a minute by EventBridge Scheduler, sends steady traffic to both endpoints for a 50-second Run_Window so CloudWatch has request, error, and latency data to evaluate while a test or drill runs, and it emits one Run_Summary JSON line per run. Its schedule is disabled by default and is enabled only for M2 tests and drills, so the load runs only then and not continuously. A **Reset_Script** (`scripts/reset.ts`) deletes all orders and restores seeded stock so load tests can start from a known state. It is a dry-run by default and changes data only with `--yes`, and it reads `DIRECT_URL` only. The Reset_Script and Seed_Script share one **Seed_Fixture** module, which is the only place the seeded products are defined.

This spec delivers code only. Kiro writes no Terraform; the demo infrastructure (API Gateway, Lambdas, SSM parameter, IAM roles, CloudWatch alarms) is provisioned separately by Claude Code under `infra/demo/`. Requirement 10 is satisfied by this document enumerating the environment variables, IAM permissions, and bundle paths the code depends on, and by stating that Terraform/infra is out of scope for this spec.

### Key design decisions

- **Prisma 7 with `prisma-client` generator and `@prisma/adapter-pg`.** Prisma 7 uses the `prisma-client` generator with a required `output` directory, no `url` or `directUrl` in `schema.prisma`, and a `prisma.config.ts` file that points the Prisma CLI (migrate, seed) at the direct connection (`DIRECT_URL`). At runtime, the Lambda handlers create a `PrismaClient` with a `PrismaPg` adapter that uses the transaction pooler `DATABASE_URL`. No Rust query-engine binary, no `engineType`, no `previewFeatures`, no `binaryTargets` — Prisma 7 ships no native binary by default.
- **Connection pool settings on the `pg` pool, not URL params.** The `PrismaPg` adapter is configured with `max: 1` (one connection per warm Lambda container), `connectionTimeoutMillis: 2000` (2 s to acquire), and `query_timeout: 2000` (2 s per query, matching the requirements' DB timeout). No `pgbouncer=true` or `connection_limit=1` URL parameters — those were Prisma 6 concepts and are not used in Prisma 7.
- **One Prisma client, reused across warm starts.** The client is instantiated at module scope, outside the handler, so a warm container reuses its `pg` pool. We do not call `$disconnect()` per request.
- **Fault switch is checkout-only and fail-open.** Only the checkout handler reads the SSM fault flag, caches it in memory for 5 s, and ignores it (process normally) when it is missing, invalid, or past its `until` timestamp. If the SSM read itself fails, it caches a "no flag" sentinel for 5 s so it never retries SSM on every request. The catalog handler never imports the fault module.
- **Faults are simulated, not real.** `db-timeout` waits 3000 ms then returns 500 with a realistic Postgres timeout error string; `error` returns 500 immediately; `latency` waits `latencyMs` then runs normally. None of these query the database (FIS cannot touch Supabase, so DB faults are faked at the Lambda layer).
- **Metrics come for free; we do not throw to inflate `Errors`.** Lambda emits `AWS/Lambda` `Invocations` and `Duration` automatically. The drill's 5xx alarm watches the API Gateway `5xx` metric, not the Lambda `Errors` metric, so handlers return 5xx responses normally rather than throwing.
- **Per-handler esbuild bundles.** Each handler builds to its own **ESM** bundle under `demo-harness/dist/`: `catalog.mjs` and `checkout.mjs` (esbuild `outExtension` maps `.js` to `.mjs`), with `@aws-sdk/client-ssm` marked external (provided by the Lambda runtime) and everything else bundled in. A `createRequire` banner supplies `require` for bundled CommonJS dependencies such as `pg`. The Load_Generator builds to its own ESM bundle too (`dist/loadgen.mjs`), as Requirement 13.1 asks. The catalog/checkout build settings are deployed and are not changed by this spec.
- **Load generator is a pure core plus a thin shell.** Scheduling, config parsing, percentile math, and summary building are pure functions in `src/lib/loadgen-core.ts`. The runner takes `fetch`, a clock, and a sleep function as injected parameters. The Lambda entry point `src/loadgen.ts` only wires in the real `fetch`, `Date.now`, and `setTimeout`.
- **Deterministic traffic.** The load generator picks products round-robin from the Seed_Fixture and spaces requests evenly. No randomness, so two runs of the same config send the same schedule (matches the steering rule "fear is data").
- **Zero runtime dependencies for the load generator.** It uses Node 22's built-in `fetch`, `AbortController`, and `AbortSignal.timeout`. No entry is added to `dependencies` in `package.json` (Requirement 11.12).
- **Load generator is HTTP-only.** It reaches the Target_App only through `fetch` to `BASE_URL`. It imports no AWS SDK and never invokes the catalog, checkout, or any other Lambda directly, because the API Gateway per-route metrics the alarms read exist only for traffic that goes through API Gateway (Requirement 11.14).
- **The M1 handlers are not touched.** This work does not modify `src/catalog.ts`, `src/checkout.ts`, `prisma/schema.prisma`, or their deployed behavior (Requirement 13.14). Checkout does not read or change `stock`, so stock levels never cause an error response and the load generator needs no stock handling.
- **Reset is a dry-run unless told otherwise.** `reset.ts` writes nothing without `--yes`, reads only `DIRECT_URL`, and prints the database host so the operator can see which database it is pointed at before confirming (Requirements 13.7 to 13.13).
- **One fixture, two consumers.** `scripts/seed-fixture.ts` is a plain data module with no imports. The Seed_Script, Reset_Script, and Load_Generator all import it, so the Seeded_Products are defined in exactly one file (Requirement 13.3).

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

### Load generator flow

Each minute the Scheduler invokes the Load_Generator. It parses its config, builds a merged request schedule for the 50-second Run_Window, runs the schedule with at most 3 requests in flight, then logs one Run_Summary line.

```mermaid
sequenceDiagram
  participant SCH as EventBridge Scheduler (infra, Claude Code)
  participant LG as loadgen handler
  participant CORE as loadgen-core (pure)
  participant API as Target_App (BASE_URL)
  SCH->>LG: invoke (rate(1 minute))
  LG->>CORE: parseConfig(env)
  alt config invalid
    CORE-->>LG: error
    LG-->>LG: stderr error, empty Run_Summary, return
  else config valid
    LG->>CORE: buildSchedule(config)
    loop each planned request (offset order, max 3 in flight)
      LG->>API: fetch (4s timeout)
      API-->>LG: status / network error / timeout
      LG->>CORE: record outcome
    end
    Note over LG: at 50s: stop starting, abort in-flight (recorded as cut)
    LG->>CORE: summarize(outcomes)
    LG-->>LG: log one Run_Summary JSON line
  end
```

The Load_Generator talks to the Target_App only over HTTP at `BASE_URL`, through API Gateway, so the per-route API Gateway metrics reflect its traffic. It never touches the database, SSM, the AWS SDK, or another Lambda, and it does not read the Fault_Flag. Faults reach it only as 5xx responses or latency.

The Reset_Script is a separate developer task (`npm run reset`). It connects to the database directly via `DIRECT_URL` (never `DATABASE_URL`), the same path as the Seed_Script. Without `--yes` it only reads and reports.

## Components and Interfaces

All source lives under `demo-harness/`:

```text
demo-harness/
  package.json
  tsconfig.json
  prisma.config.ts            # Prisma CLI config (migrate, seed) — uses DIRECT_URL
  esbuild.config.mjs          # per-handler bundling (all ESM .mjs; catalog/checkout deployed, loadgen added)
  prisma/
    schema.prisma             # Prisma 7: no url/directUrl, generator prisma-client
    seed.ts                   # fixture upsert (run via prisma db seed)
  scripts/
    seed-fixture.ts           # the ONLY definition of the Seeded_Products
    reset.ts                  # Reset_Script (npm run reset)
  src/
    generated/prisma/         # prisma generate output (gitignored)
    lib/
      db.ts                   # PrismaClient singleton (PrismaPg adapter)
      fault-flag.ts           # SSM read + 5s cache + decision
      logger.ts               # one structured JSON line per request
      http.ts                 # response helpers (json/error/timeout)
      loadgen-core.ts         # pure: config, schedule, percentiles, summary, runner
    catalog.ts                # GET /catalog handler
    checkout.ts               # POST /checkout handler
    loadgen.ts                # Load_Generator Lambda entry point
  dist/                       # build output (gitignored)
    catalog.mjs
    checkout.mjs
    loadgen.mjs
```

Tests for the Catalog_Handler and Checkout_Handler sit next to the code they cover as `*.test.ts` (steering convention), for example `src/lib/fault-flag.test.ts`.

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

It reads the product list from `scripts/seed-fixture.ts` (Requirement 13.3) rather than defining products inline. It upserts at least five `Product` rows using fixed ids `prod-001`, `prod-002`, … as the upsert key, each with a non-empty `name`, `price > 0`, and `stock >= 0`. Re-running overwrites `name`, `price`, and `stock` for an existing id rather than inserting a duplicate. On success it prints the count of rows written to stdout; on DB failure it prints an error to stderr and exits non-zero.

### `scripts/seed-fixture.ts` — Seed_Fixture

```ts
export interface SeedProduct {
  id: string;     // "prod-001", "prod-002", ...
  name: string;   // non-empty
  price: number;  // > 0
  stock: number;  // integer >= 0, the value Reset_Script restores
}
export const SEEDED_PRODUCTS: readonly SeedProduct[];
```

A data-only module with no imports, so the Load_Generator can bundle it without pulling in Prisma or `pg`. It holds at least 5 products. The Seed_Script, Reset_Script, and Load_Generator import it; no other file defines a product id, name, price, or stock value (Requirement 13.3). The fixture already exists at this path and `prisma/seed.ts` already imports it, so this spec changes neither the seeded data nor `seed.ts`.

### `src/lib/loadgen-core.ts` — Load_Generator logic

```ts
export type Route = "/catalog" | "/checkout";
// number = HTTP status; "error" = network error; "timeout" = 4 s request timeout;
// "cut" = aborted because the 50 s Run_Window ended
export type OutcomeStatus = number | "error" | "timeout" | "cut";

export interface LoadGenConfig {
  baseUrl: string;
  catalogPerMin: number;   // requests per Invocation (= per minute), default 30
  checkoutPerMin: number;  // requests per Invocation (= per minute), default 20
}

export interface PlannedRequest {
  route: Route;
  offsetMs: number;        // start offset from beginning of the Run_Window
  productId?: string;      // checkout only, from SEEDED_PRODUCTS
}

export interface Outcome {
  route: Route;
  status: OutcomeStatus;
  latencyMs: number;
  completed: boolean;      // true only when an HTTP response was received
}

export interface RunSummary {
  type: "loadgen_summary";
  runWindowMs: number;
  elapsedMs: number;
  planned: Record<Route, number>;
  counts: Record<Route, Record<string, number>>;  // route -> status -> count
  p50: number | null;
  p99: number | null;
}

export const RUN_WINDOW_MS = 50_000;
export const MAX_IN_FLIGHT = 3;
export const REQUEST_TIMEOUT_MS = 4_000;

// Pure
export function parseConfig(
  env: Record<string, string | undefined>,
): { ok: true; config: LoadGenConfig } | { ok: false; error: string };
export function buildSchedule(config: LoadGenConfig): PlannedRequest[];
export function percentile(sorted: readonly number[], p: number): number | null;
export function summarize(
  config: LoadGenConfig | null,
  outcomes: readonly Outcome[],
  elapsedMs: number,
): RunSummary;

// Runner with injected effects (network, clock, sleep)
export interface RunnerDeps {
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
}
export function runLoad(config: LoadGenConfig, deps: RunnerDeps): Promise<Outcome[]>;
```

**Config (Requirements 11.3 to 11.6).** `parseConfig` fails when `BASE_URL` is missing or empty. `CHECKOUT_PER_MIN` and `CATALOG_PER_MIN` default to 20 and 30 only when the variable is `undefined`. A set value is valid only if it matches `^\d+$` and is a safe integer, and `0` is valid. Anything else (empty string, `-1`, `1.5`, `abc`, `1e2`) is an error. Errors are collected into one message.

**Schedule (Requirement 11.7).** For a route with count `n > 0`, request `i` (0-based) has `offsetMs = i * (RUN_WINDOW_MS / n)`, so offsets start at 0 and are evenly spaced. The two routes' schedules are merged and sorted by `offsetMs`, with catalog first on ties so the order is deterministic. Checkout requests take their `productId` round-robin from `SEEDED_PRODUCTS` (index `i mod N`, restarting at the first product on every Invocation) and always use `quantity: 1`. Count `0` yields no requests for that route. The schedule ignores `stock`: the deployed Checkout_Handler does not check it, so a product with `stock` 0 still returns 201.

**Rate meaning (Requirement 11.13).** `CHECKOUT_PER_MIN` and `CATALOG_PER_MIN` are request counts per Invocation. The Scheduler fires one Invocation per minute, so they are also requests per minute. The 50 s Run_Window only sets the spacing between requests; counts are never scaled by it.

**Runner (Requirements 11.1, 11.8 to 11.11, 12.2).**

- One `AbortController` for the whole run (the window controller). A timer at `RUN_WINDOW_MS` aborts it with a dedicated reason (a sentinel `Error("run window ended")`) so the abort can be told apart from a request timeout.
- Requests start in schedule order. Before starting request `k`, the runner sleeps until `offsetMs`. If 3 requests are already in flight it waits for a slot to free up, then starts the request late rather than skipping it. A request whose start time would be at or after the window end is never started.
- Each request uses a signal built with `AbortSignal.any([windowSignal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)])`. When `fetch` rejects, the runner reads that combined signal's `reason`, which is the reason of whichever source aborted first: a `TimeoutError` is recorded as `"timeout"` (a real 4 s timeout), the window sentinel is recorded as `"cut"` (the request was still in flight when the window ended). Any other rejected `fetch`, with the signal not aborted, is recorded as `"error"`. A response with any HTTP status is recorded with that status and `completed: true`; non-2xx statuses are outcomes, not exceptions.
- The runner never throws. Every request is wrapped in try/catch, so one failure cannot stop later ones.
- Because no request starts after 50 s and each is capped at 4 s (and the window abort fires at 50 s), `runLoad` always resolves before 55 s. The runner awaits the aborted in-flight requests, which settle immediately.

**Percentiles (Requirements 12.3, 12.4).** "Completed" means an HTTP response was received, of any status. Network errors, timeouts, and cut requests have no meaningful latency and are excluded from `p50` and `p99` but still counted in `counts`. A cut request is not a slow request, so keeping `cut` apart from `timeout` stops the end-of-window abort from looking like a Target_App latency problem. `percentile` uses the nearest-rank method: for sorted values `v` of length `n` and `p` in (0, 100], the result is `v[ceil(p/100 * n) - 1]`. It returns `null` for an empty array.

**Summary (Requirements 12.1, 12.2).** `summarize` counts outcomes by route and status. Status keys are the HTTP status as a string (`"200"`, `"500"`), or `"error"`, `"timeout"`, or `"cut"`. Routes with no requests still appear, with an empty object.

### `src/loadgen.ts` — Load_Generator entry point

```ts
export const handler = async (): Promise<void>;
```

Steps: call `parseConfig(process.env)`; on error write the message to stderr (`console.error`), log an empty Run_Summary (`summarize(null, [], 0)`), and return without sending requests. Otherwise call `runLoad` with the real `fetch`, `Date.now`, and a `setTimeout`-based sleep, then `console.log(JSON.stringify(summarize(...)))` exactly once. A `finally` block guarantees the single summary line even if something unexpected throws, and the handler returns normally in every case (Requirement 12.5). The Lambda event payload is ignored.

Emitting an empty summary on a config error is a deliberate reading of Requirements 11.6 and 12.1 together. It keeps the "one Run_Summary per Invocation" rule true without exception, and operators see in CloudWatch that a run did nothing.

### `scripts/reset.ts` — Reset_Script

```ts
export interface StockChange {
  id: string;
  from: number;   // current stock in the database
  to: number;     // Seed_Fixture stock
}
export interface ResetPlan {
  ordersToDelete: number;
  stockChanges: StockChange[];   // only fixture products whose stock differs
}
export interface ResetResult {
  ordersDeleted: number;
  productsRestored: number;
}

// Pure helpers (no I/O)
export function parseArgs(argv: readonly string[]): { ok: true; yes: boolean } | { ok: false; error: string };
export function hostOf(connectionString: string): string | null;   // host name only
export function diffStock(
  fixture: readonly SeedProduct[],
  current: ReadonlyArray<{ id: string; stock: number }>,
): StockChange[];

// Database access (PrismaClient passed in)
export async function planReset(prisma: PrismaClient, fixture: readonly SeedProduct[]): Promise<ResetPlan>;   // read-only
export async function applyReset(prisma: PrismaClient, fixture: readonly SeedProduct[]): Promise<ResetResult>;  // writes
```

**Order of checks in the main block (Requirements 13.12, 13.13).** The checks run before any database client is created:

1. `parseArgs(process.argv.slice(2))`: only `--yes` or no arguments are accepted. Any other argument prints a usage message to stderr and exits non-zero.
2. Read `process.env.DIRECT_URL` and nothing else. The script never reads `DATABASE_URL`. If `DIRECT_URL` is missing or empty, print an error to stderr and exit non-zero. `import "dotenv/config"` may load `.env` into `process.env`, but the script only ever reads the one key.
3. `hostOf(DIRECT_URL)` takes the host name with `new URL(...).hostname`. If the string cannot be parsed, print a generic error to stderr (never the string itself) and exit non-zero.
4. Only now create the `PrismaPg` adapter and `PrismaClient` on `DIRECT_URL` (not `src/lib/db.ts`, not the pooler).

**Dry-run (default; Requirements 13.7, 13.9, 13.10).** `planReset` does reads only: `order.count()` and `product.findMany({ where: { id: { in: fixtureIds } }, select: { id, stock } })`, then `diffStock` keeps products whose current stock differs from the fixture. A fixture product not found in the table is skipped, never created. No write call is reachable in this path. Output, then exit 0:

```text
DRY RUN: no changes made.
Database host: db.abcd.supabase.co
Orders that would be deleted: 42
Products whose stock would be reset: 2
  prod-001: 97 -> 100
  prod-004: 3 -> 10
Run again with --yes to apply.
```

**With `--yes` (Requirements 13.7 to 13.10).** `applyReset` runs inside one `prisma.$transaction`:

1. `order.deleteMany({})` and keep its `count`.
2. For each fixture product, `product.updateMany({ where: { id, NOT: { stock } }, data: { stock } })`, summing `count`. The `NOT: { stock }` filter means only rows that differ are written, so `productsRestored` counts exactly what the dry-run listed.

Output, then exit 0:

```text
Database host: db.abcd.supabase.co
Deleted 42 orders, restored stock on 2 products
```

Only `stock` is written, so `name`, `price`, and products outside the fixture are untouched (Requirement 13.8). Missing fixture products are not created; reset restores state, it does not seed. Stock is set to absolute values and orders are removed by `deleteMany`, so a second `--yes` run changes nothing and reports 0 orders deleted and 0 products restored. The transaction makes the reset all-or-nothing. Any error, including connection failure, is caught in the main block, written to stderr (message only, never the connection string), and exits non-zero (Requirement 13.11).

`package.json` has the script `"reset": "tsx scripts/reset.ts"` (`tsx` is already a devDependency), so `npm run reset` is the dry-run and `npm run reset -- --yes` applies. It also has `"typecheck": "tsc --noEmit"`. Both already exist in the current `package.json`; this spec leaves them as they are. `tsconfig.json` must include `scripts/**/*.ts`, `prisma/seed.ts`, and `src/**/*.ts` so `tsc --noEmit` covers the fixture and reset script (Requirements 13.2, 13.5, 13.6).

### Build (`esbuild.config.mjs`)

Three entry points. `src/catalog.ts` and `src/checkout.ts` are one existing esbuild call, as deployed: `format: "esm"`, `platform: "node"`, `target: "node22"`, `outdir: "dist"`, `outExtension: { ".js": ".mjs" }`, and a `banner` that defines `require` with `createRequire(import.meta.url)` so bundled CommonJS dependencies such as `pg` work in ESM output. `@aws-sdk/client-ssm` is marked `external` (provided by the Lambda runtime, which keeps bundles small and avoids SDK version drift); `pg`, `@prisma/adapter-pg`, and the generated Prisma client are bundled in. This call is not changed by this spec. `src/loadgen.ts` is a separate esbuild call with `format: "esm"`, `platform: "node"`, `target: "node22"`, `outfile: "dist/loadgen.mjs"`, bundling `scripts/seed-fixture.ts` in and marking nothing external because it has no dependencies. The `.mjs` extension makes Node treat the file as ESM regardless of package settings. A single `npm run build` produces `dist/catalog.mjs`, `dist/checkout.mjs`, and `dist/loadgen.mjs`. The Lambda handler string for the Load_Generator is `loadgen.handler`. `pg` is an explicit `dependency` in `package.json` (it is only a peer dep of `@prisma/adapter-pg` and esbuild will otherwise strip it — see issue prisma/prisma#27506).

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

### Load generator models

Seed_Fixture entry:

```json
{ "id": "prod-001", "name": "Widget", "price": 9.99, "stock": 100 }
```

Planned request (in memory only), for checkout:

```json
{ "route": "/checkout", "offsetMs": 2500, "productId": "prod-002" }
```

Checkout body sent by the load generator: `{ "productId": "<from SEEDED_PRODUCTS>", "quantity": 1 }`.

Run_Summary (one JSON line on stdout per Invocation):

```json
{
  "type": "loadgen_summary",
  "runWindowMs": 50000,
  "elapsedMs": 50012,
  "planned": { "/catalog": 30, "/checkout": 20 },
  "counts": {
    "/catalog": { "200": 30 },
    "/checkout": { "201": 13, "500": 5, "timeout": 1, "cut": 1 }
  },
  "p50": 182,
  "p99": 3011
}
```

`p50` and `p99` are `null` when no request completed. This summary is an operational log line for the drill operator. It is not an incident event and does not use `contracts/incident-event`, so no contract fields are involved.

Reset_Script output (stdout): the dry-run and `--yes` formats are shown in the Reset_Script section above.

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

Load_Generator and Reset_Script errors:

| Condition | Behavior |
| --- | --- |
| `BASE_URL` missing, or a per-minute variable is not a non-negative integer | Error message to stderr, empty Run_Summary on stdout, no requests sent, handler returns normally |
| Network error on a request | Recorded as status `error`; run continues |
| Request exceeds 4 s | Aborted and recorded as `timeout`; run continues |
| Non-2xx response | Recorded under its HTTP status; run continues |
| Run_Window of 50 s elapses | No new requests start; in-flight requests are aborted and recorded as `cut` (not `timeout`); Run_Summary is logged; handler returns before 55 s |
| Unexpected exception inside the handler | Caught by a `finally` that still logs one Run_Summary of what was recorded; handler does not throw |
| Reset_Script gets an argument other than `--yes` | Usage message to stderr, exit non-zero, no database connection |
| Reset_Script has no `DIRECT_URL` (missing or empty) | Error to stderr, exit non-zero, no database connection; `DATABASE_URL` is never used as a fallback |
| Reset_Script cannot connect or a query fails | Transaction rolls back (with `--yes`), error to stderr, exit code non-zero |

The checkout status map above is the deployed behavior and is unchanged. Checkout does not check `stock`, so there is no out-of-stock response, and a product with `stock` 0 returns 201 like any other. No stock value can cause a 5xx; only a fault or a database failure can (Requirement 2.5).

The Load_Generator never throws. A failing Lambda invocation would add noise to the Lambda `Errors` metric of the load generator's own function and could hide a real drill signal. 5xx responses from the Target_App are the signal, and the load generator only counts them.

Guiding rules:

- **Never throw to drive `Errors`.** Faults and validation failures return 5xx/4xx responses; the handler catches its own errors — pg/Prisma connection or timeout errors return 503, any other exception returns 500. The drill's 5xx alarm watches the API Gateway `5xx` metric, so we must not throw to bump the Lambda `Errors` metric.
- **Fail open on fault config.** A missing, malformed, expired, or unreadable fault flag always means "process normally." SSM read failure caches a no-flag sentinel for 5 s and logs a warning; it never surfaces to the caller.
- **One log line per request.** Every path — including errors and faults — emits exactly one structured log line (with `status` and `faultMode` set) and returns exactly one response.
- **No connection leaks.** The Prisma client is a module singleton; handlers never `connect`/`disconnect` per request. `pg` uses `max: 1` and the Supabase transaction pooler, so one warm container holds one pooled server connection.

## Testing Strategy

Tests use Vitest (steering tech stack) and are run from `demo-harness/` with `npx vitest run`. Type checking is `npx tsc --noEmit`.

### Unit and example tests

Requirements 1 to 9: the Catalog_Handler and Checkout_Handler are tested with example-based tests using a mocked Prisma client and a mocked SSM client (status codes, validation, rounding, fault modes, cache behavior, one log line per request).

### Smoke checks

- `npx tsc --noEmit` passes for `src/`, `scripts/`, and `prisma/seed.ts` (Requirements 7.2, 13.2, 13.5, 13.6).
- `npm run build` produces `dist/catalog.mjs`, `dist/checkout.mjs`, and `dist/loadgen.mjs`, all ESM and each a separate file (8.4, 8.5, 13.1).
- `package.json` has a `reset` script that runs `scripts/reset.ts` (13.4), and its `dependencies` do not grow because of the Load_Generator (11.12).
- Reset_Script refusals, which need no database: `npm run reset -- --bogus` exits non-zero with a usage message (13.13), and `DIRECT_URL= npm run reset` exits non-zero with an error (13.12). Both stop before any connection is made.
- `git diff` shows no change to `src/catalog.ts`, `src/checkout.ts`, `prisma/schema.prisma`, or `prisma/seed.ts` (13.14).

### No automated tests for the Load_Generator, Seed_Fixture and Reset_Script

The Load_Generator, the Seed_Fixture and the Reset_Script have no automated tests. They are verified by `tsc --noEmit` and the build only.

### Not tested here

The EventBridge schedule, Lambda settings, and IAM roles are infra owned by Claude Code. The end-to-end behavior (real Lambdas, real Supabase) is covered by `scripts/golden-path` before a milestone, not by this spec's unit tests.

## Design Doc Deliverables

Fulfills Requirement 10.

### Environment variables

| Env var | Used by | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Catalog (runtime), Checkout (runtime) | Transaction pooler connection string (Supabase pooler, port 6543). Used by the `PrismaPg` adapter at runtime. Required. |
| `DIRECT_URL` | `prisma.config.ts` (CLI: migrate, seed), Seed_Script, Reset_Script | Direct/session connection string (Supabase direct, port 5432). Used by the Prisma CLI for migrations and seeding. The Reset_Script reads this variable only, and refuses to run without it. Required for local/CI. |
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
| Catalog_Handler | `demo-harness/dist/catalog.mjs` (handler `catalog.handler`) |
| Checkout_Handler | `demo-harness/dist/checkout.mjs` (handler `checkout.handler`) |
| Load_Generator | `demo-harness/dist/loadgen.mjs` (handler `loadgen.handler`) |

All three bundles are esbuild ESM bundles (`.mjs`) targeting Node 22. The catalog and checkout bundles keep `@aws-sdk/client-ssm` external and carry a `createRequire` banner; the Load_Generator bundle has no external and no banner. The seed script lives at `demo-harness/prisma/seed.ts` (run via `npx prisma db seed`) and the Reset_Script at `demo-harness/scripts/reset.ts` (run via `npm run reset`); neither is bundled into `dist/`.

### Load_Generator deliverables

Fulfills Requirements 11 and 14.

Environment variables of the Load_Generator Lambda:

| Env var | Default | Purpose |
| --- | --- | --- |
| `BASE_URL` | none, required | Base URL of the Target_App API (the API Gateway invoke URL). If missing, the run does nothing and logs an error. |
| `CHECKOUT_PER_MIN` | `20` | `POST /checkout` requests per Invocation. The schedule fires one Invocation per minute, so this is also requests per minute. Non-negative integer. |
| `CATALOG_PER_MIN` | `30` | `GET /catalog` requests per Invocation (also per minute, as above). Non-negative integer. |

Bundle path: `demo-harness/dist/loadgen.mjs`.

Scheduler requirements for Claude Code (EventBridge Scheduler):

- A schedule with expression `rate(1 minute)` targeting the Load_Generator Lambda ARN.
- An IAM role that the scheduler service assumes, with `lambda:InvokeFunction` on that Lambda's ARN. This permission belongs to the Scheduler's role only, not to the Lambda's execution role.
- The schedule is **DISABLED by default**: a Terraform variable `loadgen_enabled` with default `false` sets the schedule state. It is set to `true` only for M2 tests and drills, so the demo never generates traffic on its own.
- **Output the schedule name** (in the repo outputs file, next to the Load_Generator function name and ARN), so a drill can enable and disable the schedule by name.

Load_Generator Lambda requirements for Claude Code:

- Runtime `nodejs22.x`, handler `loadgen.handler`, code from `demo-harness/dist/loadgen.mjs`.
- Timeout of at least 60 seconds. The run takes up to about 55 s, so a smaller timeout would kill it before the summary is logged.
- Reserved concurrency of 1, so Invocations never overlap.
- Env vars above, with `BASE_URL` taken from the Terraform output of the API Gateway URL.
- Execution role with permission to write CloudWatch Logs only (for example `AWSLambdaBasicExecutionRole`) and nothing more: no SSM, no `lambda:InvokeFunction`, no VPC, no database access, and no other AWS access. The function reaches the Target_App over HTTP only.
- Output needed from Terraform, written to the repo outputs file: the API Gateway invoke URL (for `BASE_URL`), the Load_Generator function ARN and name, and the schedule name.

The Reset_Script needs `DIRECT_URL` in the developer's local `.env`, the same as the Seed_Script. It needs no AWS resources.

The Scheduler, the Lambda resources, and their permissions are infra asks owned by Claude Code. This spec edits no Terraform and no `infra/` file.

### Terraform / infra

**Terraform and `infra/` are out of scope for this spec.** This spec delivers code under `demo-harness/` only; Kiro does not edit Terraform. The demo infrastructure (API Gateway HTTP API, the two Lambda functions, the Load_Generator Lambda and its EventBridge schedule, the SSM fault-flag parameter, the IAM roles above, env-var wiring, and the CloudWatch alarms) is provisioned separately by Claude Code under `infra/demo/`.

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

### Load generator as a scheduled Lambda with a 50 s window

The stack is Lambda-only, and the steering file says EventBridge Scheduler to Lambda drives load. A one-minute schedule is the finest granularity Scheduler offers, so each Invocation spreads its requests over a 50 s window. The schedule ships disabled and is switched on only for M2 tests and drills. That leaves about 10 s of slack so one run ends before the next starts, and reserved concurrency of 1 enforces it. A fixed 3-request concurrency cap keeps the load generator from adding load on its own when the Target_App slows down, so a faulted checkout shows up as errors and latency rather than as a traffic spike.

### Pure core, injected effects

Scheduling, config parsing, and summary math are pure functions in `loadgen-core.ts`. The runner receives `fetch`, `now`, and `sleep` as parameters, and the Lambda entry point is the only place that wires in the real ones. This keeps the effectful shell thin and the logic easy to read.

### Nearest-rank percentiles over completed requests only

Latency of a request that never got a response is not a service latency, so errors and timeouts are counted but excluded from `p50` and `p99`. Nearest-rank is simple, needs no interpolation, and always returns an observed value.

### Reset by absolute values in one transaction, dry-run by default

Setting stock to the fixture value, rather than adjusting it by a delta, is what makes reset idempotent. Using `updateMany` rather than `upsert` keeps reset from creating products, so it never changes which products exist. The `NOT: { stock }` filter writes only rows that differ, so the dry-run list and the `--yes` count always agree.

The script deletes data, so the safe path is the default: no write happens without `--yes`, `DIRECT_URL` is the only connection setting it reads (a missing value stops it rather than falling back to the runtime `DATABASE_URL`), and the host name is printed so the operator sees which database is targeted. There is deliberately no second flag or environment variable that disables the dry-run.

### HTTP API (not REST API), proxy integration

An API Gateway HTTP API with Lambda proxy integration is the simplest path to per-request `{statusCode, body, headers}` control, which the handlers need for 400/404/500/503. It is cheaper and lower-config than a REST API and is sufficient for two routes. This is an infra assumption for Claude Code; no Terraform is written here.
