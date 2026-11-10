# Requirements Document

## Introduction

The demo-harness target app is a simple e-commerce API running on AWS Lambda and Supabase Postgres. It serves as the observable workload for the Sirenus Nightmare Drill: load generation hits it during M2 tests and drills, and a fault switch degrades it so that CloudWatch alarms fire and the escalation engine has a real incident to page about.

The app exposes two endpoints — `GET /catalog` (product list) and `POST /checkout` (new order) — backed by Prisma and two Supabase tables. It runs entirely under `demo-harness/`. It has no dependency on any service in `services/` or `web/`.

A Load_Generator Lambda, invoked once a minute by EventBridge Scheduler, sends steady traffic to both endpoints so that CloudWatch has data to evaluate while a test or drill runs. The schedule is disabled by default and is enabled only for M2 tests and drills, so the Target_App receives no load the rest of the time. A Reset_Script purges orders and restores seeded stock so that load tests can be repeated.

## Glossary

- **Target_App**: The Lambda-backed API Gateway application in `demo-harness/` that acts as the observable workload during a drill.
- **Catalog_Handler**: The Lambda function that handles `GET /catalog` requests.
- **Checkout_Handler**: The Lambda function that handles `POST /checkout` requests.
- **Fault_Switch**: The mechanism by which the Checkout_Handler injects faults during a drill, controlled by the Fault_Flag stored in SSM_Parameter_Store. The Catalog_Handler is never faulted.
- **Fault_Flag**: A JSON object stored in an SSM parameter named by the `FAULT_FLAG_PARAM` environment variable, with fields `mode` (`db-timeout`, `error`, or `latency`), `rate` (0 to 1), `latencyMs` (optional milliseconds), and `until` (ISO-8601 expiry timestamp), that controls whether and how the Checkout_Handler injects faults.
- **SSM_Parameter_Store**: AWS Systems Manager Parameter Store, where the Fault_Flag is stored as a JSON string.
- **Prisma_Client**: The Prisma ORM client used by both Lambda handlers to read and write Supabase Postgres.
- **Products_Table**: The Supabase Postgres table holding product records with id, name, price, and stock fields.
- **Orders_Table**: The Supabase Postgres table holding order records with id, productId, quantity, totalPrice, and createdAt fields.
- **Seed_Script**: The `prisma/seed.ts` script under `demo-harness/` that populates the Products_Table with fixture data.
- **CloudWatch**: AWS CloudWatch, where Lambda duration and error metrics are published automatically.
- **Design_Doc**: The design document produced for the demo-harness spec at `.kiro/specs/demo-harness/design.md`.
- **Load_Generator**: The Lambda function under `demo-harness/` that sends synthetic traffic to the Target_App during each Invocation.
- **Scheduler**: EventBridge Scheduler, which invokes the Load_Generator exactly once per minute while its schedule is enabled. The Scheduler schedule and its IAM permissions are owned by Claude Code.
- **Invocation**: One run of the Load_Generator. Because the Scheduler fires once per minute, one Invocation corresponds to one minute of traffic, so a count "per Invocation" is also a count per minute.
- **Run_Window**: The 50-second period, measured from the start of an Invocation, during which the Load_Generator sends requests.
- **Base_URL**: The base URL of the Target_App API, read from the `BASE_URL` environment variable.
- **Seeded_Products**: The products defined in the Seed_Fixture, with ids `prod-001`, `prod-002`, and so on.
- **Seed_Fixture**: The single TypeScript module under `demo-harness/scripts/` (for example `demo-harness/scripts/seed-fixture.ts`) that defines the Seeded_Products with their ids, names, prices, and seed stock values, and is imported by both the Seed_Script and the Reset_Script.
- **Reset_Script**: The TypeScript file `demo-harness/scripts/reset.ts`, run by an npm task in `demo-harness/package.json`, that deletes all rows from the Orders_Table and restores the stock of the Seeded_Products to their Seed_Fixture values. It runs as a dry-run by default and changes data only when given the `--yes` flag.
- **Dry_Run**: The default mode of the Reset_Script. It reads the database and reports what a reset would change, and it writes nothing.
- **Run_Summary**: The single JSON log line the Load_Generator emits at the end of each Invocation.

## Requirements

### Requirement 1: Catalog Endpoint

**User Story:** As a load generator, I want to call `GET /catalog` and receive a list of products, so that the Target_App generates measurable read traffic against Supabase.

#### Acceptance Criteria

1. WHEN a `GET /catalog` request is received, THE Catalog_Handler SHALL return HTTP 200 with `Content-Type: application/json` and a JSON array of all rows from the Products_Table.
2. WHEN a `GET /catalog` request is received, THE Catalog_Handler SHALL include `id` (string), `name` (string), `price` (number ≥ 0), and `stock` (integer ≥ 0) fields for each product in the response body.
3. WHEN the Products_Table is empty, THE Catalog_Handler SHALL return HTTP 200 with an empty JSON array `[]`.
4. IF the Prisma_Client cannot reach the database within 2 seconds, THEN THE Catalog_Handler SHALL return HTTP 503 with a JSON error object containing a `message` field.

### Requirement 2: Checkout Endpoint

**User Story:** As a load generator, I want to call `POST /checkout` with a product id and quantity, so that the Target_App generates measurable write traffic against Supabase.

#### Acceptance Criteria

1. WHEN a `POST /checkout` request is received with a valid `productId` (non-empty string) and a `quantity` that is a positive integer between 1 and 1000 inclusive, THE Checkout_Handler SHALL insert one row into the Orders_Table, compute `totalPrice` as `price * quantity` rounded to 2 decimal places using the product's price from the Products_Table, and return HTTP 201 with `Content-Type: application/json` and a JSON object containing `id`, `productId`, `quantity`, `totalPrice`, and `createdAt`.
2. WHEN a `POST /checkout` request body is missing `productId`, missing `quantity`, or contains a `quantity` that is zero, negative, non-integer, or greater than 1000, THE Checkout_Handler SHALL return HTTP 400 with a JSON error object containing a `message` field.
3. WHEN a `POST /checkout` request references a `productId` that does not exist in the Products_Table, THE Checkout_Handler SHALL return HTTP 404 with a JSON error object containing a `message` field.
4. IF the Prisma_Client cannot reach the database within 2 seconds, THEN THE Checkout_Handler SHALL return HTTP 503 with a JSON error object containing a `message` field.
5. THE Checkout_Handler SHALL NOT return a 5xx status because of a product's `stock` value. The deployed Checkout_Handler neither reads nor changes `stock`, so a request for a product with `stock` 0 is handled like any other (criterion 1), and the load run alone cannot cause the 5xx alarm to fire. Only a Fault_Flag fault (Requirement 3) or a database failure (criterion 4) may produce a 5xx from the Checkout_Handler. This criterion records existing behavior; no change to the Checkout_Handler is made for it.

### Requirement 3: Fault Switch (Checkout Only)

**User Story:** As a drill operator, I want to degrade the Checkout_Handler via a JSON flag stored in SSM Parameter Store, so that CloudWatch alarms fire without touching the Lambda deployment or AWS FIS.

#### Acceptance Criteria

1. THE Checkout_Handler SHALL read the Fault_Flag from the SSM parameter named by the `FAULT_FLAG_PARAM` environment variable and parse the value as JSON containing `mode`, `rate`, `latencyMs`, and `until` fields.
2. THE Checkout_Handler SHALL cache the parsed Fault_Flag in memory for 5 seconds and SHALL re-read the SSM parameter only after the cache expires.
3. WHEN the Fault_Flag is missing, invalid, or past its `until` timestamp, THE Checkout_Handler SHALL ignore the Fault_Flag and process the request normally.
4. WHEN the Fault_Flag `mode` is `db-timeout` and the request is selected for faulting with probability `rate`, THE Checkout_Handler SHALL wait 3000 milliseconds, return HTTP 500, and include "Postgres connection timeout (db.<project>.supabase.co:5432)" in the `error` field of the structured log line from Requirement 9.
5. WHEN the Fault_Flag `mode` is `error` and the request is selected for faulting with probability `rate`, THE Checkout_Handler SHALL return HTTP 500 immediately without querying the database.
6. WHEN the Fault_Flag `mode` is `latency` and the request is selected for faulting with probability `rate`, THE Checkout_Handler SHALL wait `latencyMs` milliseconds and then process the request normally, returning the same status and body as a healthy request.
7. IF the SSM parameter read fails, THEN THE Checkout_Handler SHALL cache a 'no flag' state for 5 seconds (so it does not retry SSM on every request), process the request normally, and log a warning to stdout.
8. WHILE the Catalog_Handler is handling any request, THE Catalog_Handler SHALL not read or apply the Fault_Flag.

### Requirement 4: Database Schema and Prisma Setup

**User Story:** As a developer, I want a Prisma schema defining the Products_Table and Orders_Table, so that the database structure is version-controlled and Prisma_Client generation is repeatable.

#### Acceptance Criteria

1. THE Prisma_Client SHALL be generated from a schema that defines a `Product` model with fields `id` (String, `@id`, cuid default), `name` (String), `price` (Float), and `stock` (Int), mapped to a table named `products` via `@@map("products")`.
2. THE Prisma_Client SHALL be generated from a schema that defines an `Order` model with fields `id` (String, `@id`, cuid default), `productId` (String), `quantity` (Int), `totalPrice` (Float), and `createdAt` (DateTime, default `now()`), mapped to a table named `orders` via `@@map("orders")`, with a `product` relation to the `Product` model via `productId` referencing `Product.id`.
3. THE Prisma_Client SHALL connect to the database URL configured in the `DATABASE_URL` environment variable using the `postgresql` provider.
4. THE Prisma_Client SHALL use `directUrl` from the `DIRECT_URL` environment variable for migrations.

### Requirement 5: Seed Data

**User Story:** As a developer, I want a seed script that populates the Products_Table with fixture data, so that the catalog endpoint returns meaningful responses during drills without manual setup.

#### Acceptance Criteria

1. WHEN the Seed_Script is executed, THE Seed_Script SHALL upsert at least 5 product rows into the Products_Table using fixed product ids of the form `prod-001`, `prod-002`, and so on as the upsert key, where each row has a non-empty `name`, a `price` greater than 0, and a `stock` of 0 or more.
2. WHEN the Seed_Script is executed and a product with a given `id` already exists, THE Seed_Script SHALL overwrite the `name`, `price`, and `stock` fields of the existing row rather than inserting a duplicate.
3. WHEN the Seed_Script completes successfully, THE Seed_Script SHALL print to stdout the count of rows successfully written (inserted or updated).
4. IF the Seed_Script cannot connect to the database, THEN THE Seed_Script SHALL print an error message to stderr and exit with a non-zero exit code.

### Requirement 6: CloudWatch Observability

**User Story:** As a drill operator, I want Lambda error counts and p99 duration to be visible in CloudWatch, so that the burn-rate alarm has data to evaluate.

#### Acceptance Criteria

1. WHEN the Catalog_Handler completes an invocation, THE Catalog_Handler SHALL produce entries in the CloudWatch `AWS/Lambda` namespace `Invocations` and `Duration` metrics for its function, without any custom configuration.
2. WHEN the Checkout_Handler completes an invocation, THE Checkout_Handler SHALL produce entries in the CloudWatch `AWS/Lambda` namespace `Invocations` and `Duration` metrics for its function, without any custom configuration.

### Requirement 7: Project Layout and Build

**User Story:** As a developer, I want all demo-harness code to live under `demo-harness/` with a single install command, so that the module boundary between the target app and the core is enforced.

#### Acceptance Criteria

1. THE Target_App SHALL reside entirely under `demo-harness/` with its own `package.json` and SHALL NOT import from `services/`, `web/`, `firmware/`, or `mcp/`.
2. THE Target_App SHALL be written in TypeScript strict mode and SHALL compile without errors using `tsc --noEmit`.
3. THE Target_App SHALL use Node 22 as the Lambda runtime.
4. THE Target_App source SHALL include a `prisma/schema.prisma` file and a `prisma/seed.ts` file under `demo-harness/`.

### Requirement 8: Lambda Runtime Constraints

**User Story:** As a developer, I want the Prisma client and Lambda bundles configured for the Node 22 runtime, so that handlers run correctly on warm and cold starts without exhausting the database connection pool.

#### Acceptance Criteria

1. THE Prisma_Client SHALL connect using a transaction pooler connection string that includes `connection_limit=1` and `pgbouncer=true` in the datasource URL.
2. THE Prisma_Client SHALL be instantiated outside the Lambda handler function and SHALL be reused across invocations on warm starts.
3. THE Prisma_Client SHALL run on the Node 22 Lambda runtime using either `binaryTargets` in the Prisma schema or a Prisma driver adapter.
4. THE Catalog_Handler SHALL build to its own bundle under `demo-harness/dist/`.
5. THE Checkout_Handler SHALL build to its own bundle under `demo-harness/dist/`.

### Requirement 9: Structured Request Logging

**User Story:** As a drill operator, I want each request to produce one structured JSON log line, so that I can correlate faults, latency, and statuses during a drill.

#### Acceptance Criteria

1. THE Catalog_Handler SHALL emit exactly one structured JSON log line per request.
2. THE Checkout_Handler SHALL emit exactly one structured JSON log line per request.
3. THE structured log line SHALL include the fields `route`, `status`, `latencyMs`, `faultMode`, and `requestId`.
4. THE `requestId` field SHALL be populated from the API Gateway request context.
5. WHEN no fault is applied to a request, THE `faultMode` field SHALL be `null`.
6. WHEN a fault is applied to a request, THE `faultMode` field SHALL be set to the active fault mode for that request.
7. WHEN a fault produces an error message (such as the db-timeout message from Requirement 3.4), THE structured log line SHALL include that message in an `error` field.

### Requirement 10: Design Doc Deliverables

**User Story:** As a developer, I want the design doc to enumerate environment variables, IAM permissions, and bundle paths, so that the implementation can be deployed without Terraform changes.

#### Acceptance Criteria

1. THE Design_Doc SHALL list all environment variables used by the handlers, including `DATABASE_URL`, `FAULT_FLAG_PARAM`, and any others.
2. THE Design_Doc SHALL list the IAM permissions required, including `ssm:GetParameter` on the fault flag parameter.
3. THE Design_Doc SHALL list the bundle path for each handler under `demo-harness/dist/`.
4. THE Design_Doc SHALL state that no Terraform or `infra/` changes are required from this spec.

### Requirement 11: Load Generator Traffic

**User Story:** As a drill operator, I want a scheduled Lambda that sends steady traffic to the Target_App, so that CloudWatch has request, error, and latency data to evaluate while an M2 test or drill is running.

#### Acceptance Criteria

1. WHEN the Load_Generator is invoked, THE Load_Generator SHALL send requests to the Base_URL using the built-in `fetch` for a Run_Window of 50 seconds and then return.
2. WHEN the Load_Generator is invoked, THE Load_Generator SHALL send `GET /catalog` requests and `POST /checkout` requests, where each checkout request body contains a `quantity` of 1 and a `productId` taken from the Seeded_Products in round-robin order (not random), so that checkout requests are spread evenly across the Seeded_Products.
3. WHERE the `CHECKOUT_PER_MIN` environment variable is not set, THE Load_Generator SHALL send 20 `POST /checkout` requests per Invocation.
4. WHERE the `CATALOG_PER_MIN` environment variable is not set, THE Load_Generator SHALL send 30 `GET /catalog` requests per Invocation.
5. WHERE the `CHECKOUT_PER_MIN` or `CATALOG_PER_MIN` environment variable is set to a non-negative integer, THE Load_Generator SHALL send that number of requests of the corresponding route per Invocation.
6. IF the `BASE_URL` environment variable is missing, or `CHECKOUT_PER_MIN` or `CATALOG_PER_MIN` is set to a value that is not a non-negative integer, THEN THE Load_Generator SHALL log an error message to stderr and return without sending requests.
7. THE Load_Generator SHALL schedule the requests of each route at evenly spaced intervals of Run_Window divided by the requested count, starting at the beginning of the Run_Window.
8. THE Load_Generator SHALL keep at most 3 requests in flight at any moment.
9. THE Load_Generator SHALL abort each request that has not completed within 4 seconds and SHALL record the request with status `timeout`.
10. WHEN the Run_Window of 50 seconds has elapsed, THE Load_Generator SHALL stop starting new requests, abort requests still in flight and record each of them with status `cut` (not `timeout`, which is reserved for criterion 9), and return before 55 seconds have elapsed since the start of the Invocation, so that the Invocation ends before the next Scheduler-triggered Invocation.
11. IF a request fails with a network error, a timeout, or a non-2xx status, THEN THE Load_Generator SHALL record the outcome and continue with the next scheduled request without throwing.
12. THE Load_Generator SHALL import no code from `services/`, `web/`, `firmware/`, or `mcp/`, and SHALL add no runtime dependencies to `demo-harness/package.json`.
13. THE `CHECKOUT_PER_MIN` and `CATALOG_PER_MIN` environment variables SHALL each mean the number of requests of that route sent per Invocation. The Scheduler fires one Invocation per minute, so that number is also the requests per minute. The Load_Generator SHALL NOT scale these counts to the Run_Window length.
14. THE Load_Generator SHALL reach the Target_App only by HTTP requests to the Base_URL, so that API Gateway per-route metrics reflect the load. THE Load_Generator SHALL NOT import or use the AWS SDK, and SHALL NOT invoke the Catalog_Handler, the Checkout_Handler, or any other Lambda function directly.
15. THE Load_Generator SHALL NOT retry any request. A non-2xx status, network error, or timeout is recorded as described in criterion 11 and the Run_Summary (Requirement 12), and the Load_Generator continues with the next scheduled request.

### Requirement 12: Load Generator Run Summary

**User Story:** As a drill operator, I want one summary log line per load run, so that I can see the traffic mix, failures, and client-side latency of each run.

#### Acceptance Criteria

1. WHEN an Invocation ends, THE Load_Generator SHALL emit exactly one Run_Summary as a single JSON line to stdout.
2. THE Run_Summary SHALL include the counts of requests by route and by status, where a network error is counted under status `error`, a request that did not complete within 4 seconds (Requirement 11.9) is counted under status `timeout`, and a request aborted because the Run_Window ended (Requirement 11.10) is counted under status `cut`.
3. THE Run_Summary SHALL include the `p50` and `p99` client-observed latency in milliseconds, computed over all completed requests of the Invocation.
4. WHEN no request completed during the Invocation, THE Run_Summary SHALL report `p50` and `p99` as `null`.
5. WHEN every request in an Invocation returns a non-2xx status, a network error, or a timeout, or is cut, THE Load_Generator SHALL complete the Invocation without throwing and SHALL emit the Run_Summary.

### Requirement 13: Load Generator Build and Reset Script

**User Story:** As a developer, I want the Load_Generator bundled like the other handlers and a reset task that restores the seeded state, so that load tests can be repeated from a known state.

#### Acceptance Criteria

1. THE Load_Generator SHALL build with esbuild as an ESM bundle to its own file under `demo-harness/dist/`, separate from the Catalog_Handler and Checkout_Handler bundles, targeting the Node 22 Lambda runtime.
2. THE Load_Generator SHALL be written in TypeScript strict mode and SHALL compile without errors using `tsc --noEmit`.
3. THE Seed_Script and the Reset_Script SHALL both read the Seeded_Products from the Seed_Fixture, and the Seeded_Products SHALL be defined in no other file.
4. THE Target_App SHALL provide an npm task in `demo-harness/package.json` that runs the Reset_Script.
5. THE Reset_Script SHALL be the TypeScript file `demo-harness/scripts/reset.ts`, written in TypeScript strict mode, and SHALL compile without errors using `tsc --noEmit`.
6. THE Seed_Fixture SHALL be a TypeScript file under `demo-harness/scripts/` and SHALL compile without errors using `tsc --noEmit`.
7. WHEN the Reset_Script is executed with the `--yes` flag, THE Reset_Script SHALL delete all rows from the Orders_Table and SHALL set `stock` of each Seeded_Product to its Seed_Fixture value. WHEN the Reset_Script is executed without the `--yes` flag, THE Reset_Script SHALL run as a Dry_Run and SHALL NOT delete, update, or insert any row.
8. WHEN the Reset_Script is executed, THE Reset_Script SHALL leave the `name` and `price` of all products and every row of the Products_Table not in the Seed_Fixture unchanged.
9. WHEN the Reset_Script runs as a Dry_Run, THE Reset_Script SHALL print to stdout the database host (the host name only, never the user, password, or full connection string), the number of orders that would be deleted, and the ids and count of the Seeded_Products whose stock would be reset, and SHALL exit with code 0 without changing any data. A Seeded_Product counts as "to be reset" or "restored" only when its current `stock` differs from its Seed_Fixture value; a Seeded_Product already at its fixture value is not listed or counted, and a Seeded_Product missing from the Products_Table is neither created nor counted. WHEN the Reset_Script completes a reset with `--yes`, THE Reset_Script SHALL print to stdout the database host, the number of orders deleted, and the number of products restored (counted the same way), and SHALL exit with code 0.
10. WHEN the Reset_Script is executed with `--yes` twice in succession, THE Reset_Script SHALL leave the database in the same state after the second execution as after the first, and SHALL report 0 orders deleted and 0 products restored on the second execution. WHEN the Reset_Script runs as a Dry_Run any number of times, THE database state SHALL be identical before and after.
11. IF the Reset_Script cannot connect to the database or a database operation fails, THEN THE Reset_Script SHALL print an error message to stderr and exit with a non-zero exit code.
12. THE Reset_Script SHALL read its database connection string only from the `DIRECT_URL` environment variable and SHALL NEVER read `DATABASE_URL`. IF `DIRECT_URL` is missing or empty, THEN THE Reset_Script SHALL print an error message to stderr, exit with a non-zero exit code, and make no database connection.
13. IF the Reset_Script receives any argument other than `--yes`, THEN THE Reset_Script SHALL print a usage message to stderr, exit with a non-zero exit code, and make no database connection. The Reset_Script SHALL NOT accept any other flag, environment variable, or prompt that turns off the Dry_Run default.
14. THE work in Requirements 11 to 14 SHALL NOT modify `src/catalog.ts`, `src/checkout.ts`, `prisma/schema.prisma`, or the deployed behavior of the Catalog_Handler and Checkout_Handler. THE Seed_Script (`prisma/seed.ts`) already reads the Seeded_Products from the Seed_Fixture, so criterion 3 requires no change to it.

### Requirement 14: Load Generator Design Doc Deliverables

**User Story:** As a developer, I want the design doc to list the Load_Generator deployment needs, so that Claude Code can provision the schedule without further questions.

#### Acceptance Criteria

1. THE Design_Doc SHALL list the environment variables of the Load_Generator, including `BASE_URL`, `CHECKOUT_PER_MIN`, and `CATALOG_PER_MIN`, with their defaults.
2. THE Design_Doc SHALL list the bundle path of the Load_Generator under `demo-harness/dist/`.
3. THE Design_Doc SHALL list the Scheduler requirements for Claude Code: a `rate(1 minute)` schedule, the target Lambda ARN, and the IAM role permitting `lambda:InvokeFunction` on the Load_Generator. THE schedule SHALL be DISABLED by default through a Terraform variable `loadgen_enabled` with default `false`, and SHALL be enabled only for M2 tests and drills. THE Design_Doc SHALL ask Claude Code to output the schedule name so that a drill can enable it.
4. THE Design_Doc SHALL list the Load_Generator Lambda requirements for Claude Code: a timeout of at least 60 seconds, and reserved concurrency of 1 so that Invocations never overlap.
5. THE Design_Doc SHALL state that the Load_Generator Lambda's execution role needs no IAM permissions beyond writing CloudWatch Logs: no SSM, no `lambda:InvokeFunction`, and no database or other AWS access. (`lambda:InvokeFunction` in criterion 3 belongs to the Scheduler's role, not the Lambda's execution role.)
6. THE Design_Doc SHALL state that the Scheduler, the Lambda resources, and the permissions are infra asks owned by Claude Code and that no Terraform is edited by this spec.
