# Requirements Document

## Introduction

The demo-harness Target_App is a small e-commerce API on AWS Lambda and Supabase Postgres. It is the observable workload for the Sirenus Nightmare Drill: load generation hits it during M2 tests and drills, and a fault switch degrades it so CloudWatch alarms fire and the escalation engine has a real incident to page about. It exposes `GET /catalog` (product list) and `POST /checkout` (new order), backed by two Supabase tables. It lives under `demo-harness/` and depends on nothing in `services/` or `web/`. A Load_Generator Lambda, invoked once a minute by the Scheduler, sends steady traffic to both endpoints so CloudWatch has data to evaluate. The schedule is disabled by default and enabled only for M2 tests and drills. A Reset_Script purges orders and restores seeded stock so load tests can be repeated.

## Glossary

- **Target_App**: The Lambda-backed API in `demo-harness/` that acts as the workload during a drill.
- **Fault_Flag**: The JSON object in SSM Parameter Store, named by `FAULT_FLAG_PARAM`, with `mode` (`db-timeout`, `error`, `latency`), `rate` (0 to 1), `latencyMs` (optional) and `until` (ISO-8601 expiry). Only the Checkout_Handler reads it.
- **Seed_Fixture**: The single TypeScript module under `demo-harness/scripts/` that defines the Seeded_Products (id, name, price, seed stock).
- **Seeded_Products**: The products in the Seed_Fixture, with ids `prod-001`, `prod-002`, and so on.
- **Load_Generator**: The Lambda that sends synthetic traffic to the Target_App.
- **Invocation**: One run of the Load_Generator. One Invocation is one minute of traffic, so a count per Invocation is also a count per minute.
- **Run_Window**: The 50-second period from the start of an Invocation during which requests are sent.
- **Run_Summary**: The single JSON log line the Load_Generator emits per Invocation.
- **Dry_Run**: The default Reset_Script mode. It reads and reports; it writes nothing.

## Requirements

### Requirement 1: Catalog Endpoint

**User Story:** As a load generator, I want to call `GET /catalog` and receive a list of products, so that the Target_App generates measurable read traffic against Supabase.

#### Acceptance Criteria
1. WHEN a `GET /catalog` request is received, THE Catalog_Handler SHALL return HTTP 200 with `Content-Type: application/json` and a JSON array of all rows from the Products_Table.
2. WHEN a `GET /catalog` request is received, THE Catalog_Handler SHALL include `id` (string), `name` (string), `price` (number ≥ 0) and `stock` (integer ≥ 0) for each product.
3. WHEN the Products_Table is empty, THE Catalog_Handler SHALL return HTTP 200 with `[]`.
4. IF the database cannot be reached within 2 seconds, THEN THE Catalog_Handler SHALL return HTTP 503 with a JSON error object containing a `message` field.

### Requirement 2: Checkout Endpoint

**User Story:** As a load generator, I want to call `POST /checkout` with a product id and quantity, so that the Target_App generates measurable write traffic against Supabase.

#### Acceptance Criteria
1. WHEN a `POST /checkout` request has a non-empty `productId` and a `quantity` that is an integer from 1 to 1000, THE Checkout_Handler SHALL insert one row into the Orders_Table, compute `totalPrice` as the product's `price * quantity` rounded to 2 decimal places, and return HTTP 201 with `Content-Type: application/json` and an object with `id`, `productId`, `quantity`, `totalPrice` and `createdAt`.
2. WHEN a `POST /checkout` body is missing `productId`, is missing `quantity`, or has a `quantity` that is zero, negative, non-integer or greater than 1000, THE Checkout_Handler SHALL return HTTP 400 with a JSON error object containing a `message` field.
3. WHEN a `POST /checkout` request references a `productId` that is not in the Products_Table, THE Checkout_Handler SHALL return HTTP 404 with a JSON error object containing a `message` field.
4. IF the database cannot be reached within 2 seconds, THEN THE Checkout_Handler SHALL return HTTP 503 with a JSON error object containing a `message` field.
5. THE Checkout_Handler SHALL NOT return a 5xx status because of a product's `stock` value. The deployed Checkout_Handler neither reads nor changes `stock`, so a request for a product with `stock` 0 is handled like any other (criterion 1), and the load run alone cannot cause the 5xx alarm to fire. Only a Fault_Flag fault (Requirement 3) or a database failure (criterion 4) may produce a 5xx. This criterion records existing behavior; no change to the Checkout_Handler is made for it.

### Requirement 3: Fault Switch (Checkout Only)

**User Story:** As a drill operator, I want to degrade the Checkout_Handler via a JSON flag in SSM Parameter Store, so that CloudWatch alarms fire without touching the Lambda deployment or AWS FIS.

#### Acceptance Criteria
1. THE Checkout_Handler SHALL read the Fault_Flag from the SSM parameter named by `FAULT_FLAG_PARAM` and parse it as JSON with `mode`, `rate`, `latencyMs` and `until`.
2. THE Checkout_Handler SHALL cache the parsed Fault_Flag in memory for 5 seconds and re-read SSM only after the cache expires.
3. WHEN the Fault_Flag is missing, invalid, or past its `until` timestamp, THE Checkout_Handler SHALL ignore it and process the request normally.
4. WHEN `mode` is `db-timeout` and the request is selected for faulting with probability `rate`, THE Checkout_Handler SHALL wait 3000 milliseconds, return HTTP 500, and put "Postgres connection timeout (db.<project>.supabase.co:5432)" in the `error` field of the log line from Requirement 5.
5. WHEN `mode` is `error` and the request is selected for faulting with probability `rate`, THE Checkout_Handler SHALL return HTTP 500 immediately without querying the database.
6. WHEN `mode` is `latency` and the request is selected for faulting with probability `rate`, THE Checkout_Handler SHALL wait `latencyMs` milliseconds and then process the request normally, returning the same status and body as a healthy request.
7. IF the SSM read fails, THEN THE Checkout_Handler SHALL cache a "no flag" state for 5 seconds, process the request normally, and log a warning to stdout.
8. WHILE handling any request, THE Catalog_Handler SHALL NOT read or apply the Fault_Flag.

### Requirement 4: Seed Data

**User Story:** As a developer, I want a seed script that populates the Products_Table with fixture data, so that the catalog returns meaningful responses during drills without manual setup.

#### Acceptance Criteria
1. WHEN the Seed_Script runs, THE Seed_Script SHALL upsert at least 5 product rows keyed by fixed ids `prod-001`, `prod-002`, and so on, each with a non-empty `name`, a `price` greater than 0 and a `stock` of 0 or more.
2. WHEN the Seed_Script runs and a product with the given `id` exists, THE Seed_Script SHALL overwrite its `name`, `price` and `stock` rather than insert a duplicate.
3. WHEN the Seed_Script completes, THE Seed_Script SHALL print to stdout the count of rows written.
4. IF the Seed_Script cannot connect to the database, THEN THE Seed_Script SHALL print an error to stderr and exit non-zero.

### Requirement 5: Observability and Request Logging

**User Story:** As a drill operator, I want Lambda metrics in CloudWatch and one structured log line per request, so that the burn-rate alarm has data and I can correlate faults, latency and statuses.

#### Acceptance Criteria
1. WHEN the Catalog_Handler or the Checkout_Handler completes an invocation, THE handler SHALL produce `Invocations` and `Duration` entries in the CloudWatch `AWS/Lambda` namespace for its function, without custom configuration.
2. THE Catalog_Handler and THE Checkout_Handler SHALL each emit exactly one structured JSON log line per request.
3. THE log line SHALL include `route`, `status`, `latencyMs`, `faultMode` and `requestId`, with `requestId` taken from the API Gateway request context.
4. WHEN no fault is applied, THE `faultMode` field SHALL be `null`.
5. WHEN a fault is applied, THE `faultMode` field SHALL be the active fault mode.
6. WHEN a fault produces an error message (such as the one in Requirement 3.4), THE log line SHALL include it in an `error` field.

### Requirement 6: Load Generator Traffic

**User Story:** As a drill operator, I want a scheduled Lambda that sends steady traffic to the Target_App, so that CloudWatch has request, error and latency data while an M2 test or drill runs.

#### Acceptance Criteria
1. WHEN invoked, THE Load_Generator SHALL send requests to the Base_URL using the built-in `fetch` for a Run_Window of 50 seconds and then return.
2. WHEN invoked, THE Load_Generator SHALL send `GET /catalog` and `POST /checkout` requests, where each checkout body has a `quantity` of 1 and a `productId` taken from the Seeded_Products in round-robin order (not random).
3. WHERE `CHECKOUT_PER_MIN` is not set, THE Load_Generator SHALL send 20 `POST /checkout` requests per Invocation.
4. WHERE `CATALOG_PER_MIN` is not set, THE Load_Generator SHALL send 30 `GET /catalog` requests per Invocation.
5. WHERE `CHECKOUT_PER_MIN` or `CATALOG_PER_MIN` is set to a non-negative integer, THE Load_Generator SHALL send that number of requests of that route per Invocation.
6. THE `CHECKOUT_PER_MIN` and `CATALOG_PER_MIN` values SHALL each mean requests of that route per Invocation (also per minute), and THE Load_Generator SHALL NOT scale them to the Run_Window length.
7. THE Load_Generator SHALL space the requests of each route evenly, at intervals of Run_Window divided by the requested count, starting at the beginning of the Run_Window.
8. THE Load_Generator SHALL keep at most 3 requests in flight at any moment.

### Requirement 7: Load Generator Failure Handling

**User Story:** As a drill operator, I want the Load_Generator to survive a broken Target_App, so that a faulted checkout shows up as errors and latency and not as a failed load run.

#### Acceptance Criteria
1. IF `BASE_URL` is missing, or `CHECKOUT_PER_MIN` or `CATALOG_PER_MIN` is set to a value that is not a non-negative integer, THEN THE Load_Generator SHALL log an error to stderr and return without sending requests.
2. THE Load_Generator SHALL abort each request not completed within 4 seconds and record it with status `timeout`.
3. WHEN the 50-second Run_Window has elapsed, THE Load_Generator SHALL stop starting new requests, abort requests still in flight and record each with status `cut` (not `timeout`, which is reserved for criterion 2), and return before 55 seconds have elapsed since the start of the Invocation.
4. IF a request fails with a network error, a timeout or a non-2xx status, THEN THE Load_Generator SHALL record the outcome and continue with the next scheduled request without throwing.
5. THE Load_Generator SHALL NOT retry any request.
6. WHEN every request in an Invocation returns non-2xx, fails with a network error or timeout, or is cut, THE Load_Generator SHALL complete the Invocation without throwing and emit the Run_Summary.

### Requirement 8: Load Generator Run Summary

**User Story:** As a drill operator, I want one summary log line per load run, so that I can see the traffic mix, failures and client-side latency of each run.

#### Acceptance Criteria
1. WHEN an Invocation ends, THE Load_Generator SHALL emit exactly one Run_Summary as a single JSON line to stdout.
2. THE Run_Summary SHALL include request counts by route and by status, where a network error is counted as `error`, a request that did not complete within 4 seconds (Requirement 7.2) as `timeout`, and a request aborted at the end of the Run_Window (Requirement 7.3) as `cut`.
3. THE Run_Summary SHALL include the `p50` and `p99` client-observed latency in milliseconds, computed over all completed requests of the Invocation.
4. WHEN no request completed during the Invocation, THE Run_Summary SHALL report `p50` and `p99` as `null`.

### Requirement 9: Reset Behavior

**User Story:** As a developer, I want a reset task that restores the seeded state, so that load tests can be repeated from a known state.

#### Acceptance Criteria
1. WHEN the Reset_Script runs with the `--yes` flag, THE Reset_Script SHALL delete all rows from the Orders_Table and set `stock` of each Seeded_Product to its Seed_Fixture value.
2. WHEN the Reset_Script runs without `--yes`, THE Reset_Script SHALL run as a Dry_Run and SHALL NOT delete, update or insert any row.
3. THE Reset_Script SHALL leave the `name` and `price` of all products, and every Products_Table row not in the Seed_Fixture, unchanged.
4. WHEN the Reset_Script runs as a Dry_Run, THE Reset_Script SHALL print to stdout the database host (host name only, never the user, password or full connection string), the number of orders that would be deleted, and the ids and count of Seeded_Products whose stock would be reset, and exit with code 0 without changing data.
5. A Seeded_Product SHALL count as "to be reset" or "restored" only when its current `stock` differs from its Seed_Fixture value. A Seeded_Product already at its fixture value is not listed or counted, and one missing from the Products_Table is neither created nor counted.
6. WHEN a reset with `--yes` completes, THE Reset_Script SHALL print to stdout the database host, the number of orders deleted and the number of products restored, and exit with code 0.
7. WHEN the Reset_Script runs with `--yes` twice in succession, THE database state SHALL be the same after the second run as after the first, and the second run SHALL report 0 orders deleted and 0 products restored.
8. WHEN the Reset_Script runs as a Dry_Run any number of times, THE database state SHALL be identical before and after.

### Requirement 10: Reset Safety

**User Story:** As a developer, I want the reset to refuse unsafe use, so that it can never wipe a database by accident.

#### Acceptance Criteria
1. IF the Reset_Script cannot connect to the database or a database operation fails, THEN THE Reset_Script SHALL print an error to stderr and exit non-zero.
2. THE Reset_Script SHALL read its connection string only from `DIRECT_URL` and NEVER from `DATABASE_URL`.
3. IF `DIRECT_URL` is missing or empty, THEN THE Reset_Script SHALL print an error to stderr, exit non-zero and make no database connection.
4. IF the Reset_Script receives any argument other than `--yes`, THEN THE Reset_Script SHALL print a usage message to stderr, exit non-zero and make no database connection.
5. THE Reset_Script SHALL NOT accept any other flag, environment variable or prompt that turns off the Dry_Run default.

### Requirement 11: Module Boundaries

**User Story:** As a developer, I want the demo-harness isolated from the core and its deployed handlers left alone, so that deleting it leaves the core deployable.

#### Acceptance Criteria
1. THE Target_App SHALL reside entirely under `demo-harness/` and SHALL NOT import from `services/`, `web/`, `firmware/` or `mcp/`.
2. THE Load_Generator SHALL import nothing from `services/`, `web/`, `firmware/` or `mcp/`, and SHALL add no runtime dependencies.
3. THE Load_Generator SHALL reach the Target_App only by HTTP requests to the Base_URL, so that API Gateway per-route metrics reflect the load. It SHALL NOT use the AWS SDK or invoke any Lambda directly.
4. THE Seeded_Products SHALL be defined only in the Seed_Fixture, and THE Seed_Script and THE Reset_Script SHALL both read them from it.
5. THE Load_Generator, Seed_Fixture and Reset_Script work SHALL NOT modify `src/catalog.ts`, `src/checkout.ts`, `prisma/schema.prisma`, or the deployed behavior of the Catalog_Handler and Checkout_Handler.
