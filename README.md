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

## Plugin-first design

Sirenus never calls your app or scans your alarms. It reacts to CloudWatch alarm state changes that AWS sends to EventBridge. Two things decide what it does with an alarm:

| What | Required | Effect |
| --- | --- | --- |
| Alarm **name** starts with `sirenus-page-` (`page_alarm_prefix` in `infra/core`) | Yes | ALARM opens an incident, or raises one already open for that alarm. OK closes it. |
| Alarm **tag** `sirenus:logs` = a log group name prefix | No | The control room shows error logs from matching log groups next to the incident. |

- **Same account and region as the core.** The EventBridge rule only sees alarms on its own regional default bus. An alarm anywhere else never reaches Sirenus. The control room also skips logs and CloudTrail for an alarm ARN in another account or region.
- **No alarm actions needed.** EventBridge receives every state change on its own. The alarm doesn't have to target SNS.
- **The alarm description is read aloud on the call.** Keep it at most 140 characters, plain words, no `<` or `>`.
- **The tag only matters after an incident opens.** When someone opens the incident, the core reads the tag, then queries the matching log groups around the alarm time and redacts the results. Without the tag, paging works the same and the logs section stays empty.

## Alarm-based alerting

Sirenus pages on alarms, not on apps. Any alarm that matches the prefix is picked up with no registration, and the core has no idea which app an alarm belongs to.

- **One alarm, one incident.** The dedup key is the alarm ARN, so each alarm has at most one open incident. Two page alarms from the same app firing together open two incidents and two call flows. To page once per outage, combine the app's alarms into one composite page alarm, as the demo target does with its burn-rate and latency alarms.
- **One roster for everything.** Every incident calls the same tier 1 and tier 2 people. There is no routing by app or team.
- **One beacon.** All incidents drive the same light.
- **Grouping is only by convention.** An alarm's name and its `sirenus:logs` tag hint at which app it belongs to, but the core never uses them to route or group incidents.

The only adapter today is for CloudWatch alarms. The core itself only reads incident events sent to `POST /v0/incident-events` (IAM-protected), so another alert source needs only a new adapter that sends the same event.

## Deploy the control room

After the core is configured (Terraform in `infra/core`, names in `infra/outputs/core.json`):

1. `cd services && npm ci && npm run build`
2. `cd infra/core && terraform apply`. If the AWS account already has an API Gateway CloudWatch role in this region, set `manage_api_gateway_account = false` first.
3. Optional demo target: `cd infra/demo && terraform apply`
4. `scripts/add-operator.sh <email>` for yourself, and `scripts/add-operator.sh --demo judge` for the shared demo account. Its password is only in SSM; the script prints how to read it.
5. `scripts/deploy-web.sh`, then open the `web_url` output.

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
