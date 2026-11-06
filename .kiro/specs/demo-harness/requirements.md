# Requirements Document

## Introduction

The demo-harness target app is a simple e-commerce API running on AWS Lambda and Supabase Postgres. It serves as the observable workload for the Sirenus Nightmare Drill: load generation hits it continuously during a drill, and a fault switch degrades it so that CloudWatch alarms fire and the escalation engine has a real incident to page about.

The app exposes two endpoints — `GET /catalog` (product list) and `POST /checkout` (new order) — backed by Prisma and two Supabase tables. It runs entirely under `demo-harness/`. It has no dependency on any service in `services/` or `web/`.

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
- **Seed_Script**: The `seed.ts` script under `demo-harness/` that populates the Products_Table with fixture data.
- **CloudWatch**: AWS CloudWatch, where Lambda duration and error metrics are published automatically.
- **Design_Doc**: The design document produced for the demo-harness spec at `.kiro/specs/demo-harness/design.md`.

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
4. THE Target_App source SHALL include a `prisma/schema.prisma` file and a `src/seed.ts` file under `demo-harness/`.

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
