# Brief: M2 Detection infra requests (from the escalation-adapter design)

From: Kiro (spec `escalation-adapter`). To: Claude Code. Owner: Phuoc.

## Goal

Deploy the two M2 Lambdas and wire them so a CloudWatch alarm state change reaches the ingest stub over an IAM-protected route. Kiro writes no Terraform. Behaviour is in `.kiro/specs/escalation-adapter/requirements.md`; decisions are in `.kiro/specs/escalation-adapter/design.md`.

## Module

M2 Detection (code side). Code: `services/cloudwatch-adapter`, `services/ingest`. Build: `cd services && npm ci && npm run build` writes `services/dist/cloudwatch-adapter.mjs` and `services/dist/ingest.mjs`, each exporting `handler`.

## Requests (`infra/core/`)

1. Two functions, runtime Node 22, handlers `cloudwatch-adapter.handler` and `ingest.handler`, arm64 is fine (pure JavaScript).
2. Memory: adapter 256 MB, ingest 128 MB.
3. Adapter timeout 15 s. Worst case is 2 attempts x 5 s plus one 1 s delay = 11 s, plus about 4 s margin for first credential resolution, DNS/TLS and logging. Do not go below 12 s. Ingest timeout 5 s.
4. Adapter environment: `INGEST_URL` = full invoke URL of the core HTTP API including `/v0/incident-events`. No other variable. The ingest Lambda gets none.
5. HTTP API route `POST /v0/incident-events`, authorization `AWS_IAM`, payload format 2.0, integrated with the ingest Lambda.
6. Adapter role: `execute-api:Invoke` on that one route only, plus basic logging. Ingest role: basic logging only.
7. Adapter async invoke config: 2 retries (default), maximum event age 300 s, on-failure destination an SQS queue (adapter role needs `sqs:SendMessage` on it). The adapter throws only after 2 failed in-process attempts, so a throw always means a retry is worthwhile. Permanent rejections never throw.
8. EventBridge rule on "CloudWatch Alarm State Change" for the `sirenus-page-` alarm prefix, targeting the adapter. The adapter does not check the prefix.
9. One log group per Lambda, so `scripts/golden-path` can count `incident_event_received` (ingest) and `incident_event_sent` (adapter).
10. Outputs written to the repo outputs file: ingest URL, both function names, both log group names.

## Done when

- A synthetic alarm state change event reaches the adapter and the ingest log group shows one `incident_event_received` line.
- Alarm to `incident_event_sent` is well under the 60 s target.
- A failing ingest (forced 5xx) ends with the event in the on-failure queue.
