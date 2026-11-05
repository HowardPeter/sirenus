---
inclusion: always
---

# Tech stack

Everything here is LOCKED. Use the fallback only if the main choice blocks, and tell the owner first.

| Layer | Use | Fallback |
| --- | --- | --- |
| IaC | Terraform (owned by Claude Code) | CDK |
| Backend | TypeScript on Lambda, Node 22 | Python |
| Orchestration | Step Functions Standard | — |
| Data | DynamoDB, 1 table; target app on Supabase Postgres | — |
| Realtime | API Gateway WebSocket | AppSync Events |
| Frontend | React + Vite + one component library | — |
| Auth | Cognito (1 demo account) | — |
| Telephony | Amazon Connect outbound + Polly + DTMF, us-east-1 | — |
| Light | ESP32 + WS2812, PlatformIO, MQTT on IoT Core | Virtual light only |
| Chaos | AWS FIS + load gen (EventBridge Scheduler → Lambda) | Lambda self-injects faults |
| MCP | `sirenus-mcp` (TypeScript, MCP SDK), dev time only | — |
| Test | Vitest, Step Functions TestState API | — |
| CI/CD | GitHub Actions + OIDC | — |

## Architecture

```text
FIS / fault switch -> target app (API GW + Lambda + Supabase)
  -> CloudWatch alarms -> composite alarm
  -> EventBridge (ALARM / OK)
  -> adapter Lambda -> incident event (contracts/)
  -> Step Functions Standard
       |-> IoT Core -> beacon + virtual light
       |-> Connect + Polly call -> key 1 -> Ack API -> SendTaskSuccess
       |-> DynamoDB timeline -> API GW WebSocket -> control room
```

## Key patterns

- **Waiting for ack:** the state machine pauses on a task token (`.waitForTaskToken`). The task timeout is the wait per level. Phone, web and virtual phone acks all call the same Ack API, which calls `SendTaskSuccess`. One path means one thing to test.
- **Storage:** one DynamoDB table. Partition key = incident id; each timeline event is one item. Timeline is append-only, never update past events.
- **Idempotency:** an alarm that already has an open incident must not open a new one. Use a conditional write.
- **Adapters:** a new alert source = a new adapter Lambda that emits the contract event. The core never reads CloudWatch payloads directly.
- **Beacon state:** a Lambda publishes level 0–3 over MQTT and writes the device shadow, so the beacon is correct after a power cycle. The IoT policy lets the device subscribe only to its own topic.
- **Calls:** Step Functions → Lambda → `StartOutboundVoiceContact` with the on-call number and incident id. Keys: 1 = ack, 9 = replay. No key or hang-up = no ack; the timeout escalates.
- **Runtime code calls the HTTP API**, never `sirenus-mcp`.

## Config and secrets

- Phone numbers, Connect ARN/instance, IoT certs and other secrets live in SSM Parameter Store. Never hard-code or commit them, even in tests or seed data.
- Infra outputs (ARNs, URLs) are written by Terraform to a file in the repo. Read them from there; never edit Terraform.
- AWS access is OIDC only. No static keys.

## Environments

- One AWS account. Dev and demo are separated by Terraform state, a name prefix and an `env` tag.
- Agents deploy to dev only. Demo deploys only through CI.
- Ask the owner before deleting resources, running `terraform destroy` or force-pushing.

## Testing

| Test | Tool | When |
| --- | --- | --- |
| Unit (Lambda logic, contract parsing) | Vitest | On save + every PR |
| Contract schema/version | JSON Schema + Vitest | Every PR |
| State machine: ack L1, ack L2, no ack | Step Functions TestState API | Every PR |
| E2E golden path, timed | `scripts/golden-path` | Before each milestone |
| Hardware | Manual checklist | When firmware changes |

Common commands (run from the package folder):

```bash
npx vitest run          # unit + contract tests
npx tsc --noEmit        # type check
scripts/golden-path     # E2E replay, prints alarm -> light and alarm -> call times
```
