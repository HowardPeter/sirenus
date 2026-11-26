# Sirenus

AWS incident alerting that is hard to sleep through. When an alarm fires, Sirenus lights a physical beacon and phones the on-call. If nobody acknowledges, it escalates to the next person.

Built for the Kiroween 2026 hackathon. Under active development.

## Features

- **Burn-rate detection:** CloudWatch alarms over two windows combine into a single page point, and an alarm with an open incident doesn't page again.
- **Phone calls:** a Polly voice, The Operator, calls the on-call. Press 1 to acknowledge or 9 to replay.
- **Automatic escalation:** with no ack before the timeout, the call moves from primary to secondary.
- **Beacon:** an ESP32 LED light shows the current severity, and a virtual copy runs on the web.
- **Control room:** a realtime dashboard with the incident timeline, error logs, recent CloudTrail events and MTTA/MTTR. Fixing the cause stays on your own system; Sirenus closes the incident when the alarm returns to OK.
- **Nightmare Drill:** injects faults with AWS FIS and scores how fast people respond.

Every effect is driven by burn rate and time without an ack. Nothing is random.

### Severity levels

| Level | When | Beacon | Call |
| --- | --- | --- | --- |
| 0 Quiet | SLOs fine | Green | — |
| 1 Whisper | Burn rate rising | Yellow, slow breathe | — |
| 2 Awake | Page threshold crossed | Red blink | Primary |
| 3 Lost control | No ack after timeout | Red fast blink | Secondary |

## Architecture

```text
Monitored app -> CloudWatch alarms -> composite alarm
  -> EventBridge (ALARM / OK)
  -> adapter Lambda -> incident event
  -> Step Functions
       |-> IoT Core -> beacon + virtual light
       |-> Connect + Polly call -> key 1 -> Ack API
       |-> DynamoDB timeline -> API Gateway WebSocket -> control room
```

Step Functions pauses on a task token while it waits for an ack. Phone and web acks both go through the same Ack API. When the alarm returns to OK, the incident closes and the light turns green.

The core only talks through the incident event contract in `contracts/`. To support a new alert source, write a new adapter. The demo target app and fault injection are plugins, so the core still deploys without them.

## Deploy the control room

After the core is configured (Terraform in `infra/core`, names in `infra/outputs/core.json`):

1. `cd services && npm ci && npm run build`
2. `cd infra/core && terraform apply`. If the AWS account already has an API Gateway CloudWatch role in this region, set `manage_api_gateway_account = false` first.
3. Optional demo target: `cd infra/demo && terraform apply`
4. `scripts/add-operator.sh <email>` for yourself, and `scripts/add-operator.sh --demo judge` for the shared demo account. Its password is only in SSM; the script prints how to read it.
5. `scripts/deploy-web.sh`, then open the `web_url` output.

To show error logs next to an incident, tag your page alarm with `sirenus:logs` = a log group name prefix, for example `/aws/lambda/my-app-`.

## Tech stack

| Layer | Use |
| --- | --- |
| Infrastructure | Terraform |
| Backend | TypeScript on Lambda (Node 22) |
| Orchestration | Step Functions Standard |
| Data | DynamoDB; Supabase for the demo target app |
| Realtime | API Gateway WebSocket |
| Frontend | React + Vite |
| Auth | Cognito |
| Telephony | Amazon Connect + Polly |
| Beacon | ESP32 + WS2812, PlatformIO, MQTT on IoT Core |
| Chaos | AWS FIS |
| Tests | Vitest, Step Functions TestState API |
| CI/CD | GitHub Actions + OIDC |
