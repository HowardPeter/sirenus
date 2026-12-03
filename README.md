# Sirenus

**AWS incident alerting that is hard to sleep through.**

When an AWS alarm fires, Sirenus turns on a beacon light and phones the on-call engineer. If nobody acknowledges in time, it calls the next person. You can watch the whole incident live in a dark control room. Nightmare Drill lets you break a demo app on purpose and measure how fast your team responds.

Built for the Kiroween 2026 hackathon. MIT licensed.

## How it works

1. **Something breaks.** Either a real incident, or AWS FIS injects a fault into the system while load keeps flowing.
2. **The alarm fires.** A burn-rate alarm goes to ALARM. The light turns yellow, then red.
3. **Sirenus pages.** Step Functions opens an incident, sets the light to red, and *The Operator* (a Polly voice) calls the primary on-call.
4. **Nobody answers.** When the wait runs out, Sirenus calls the secondary and the control room goes to level 3.
5. **Someone presses 1.** Escalation stops. The timeline records who acked, when, and from where (phone or web).
6. **The on-call investigates.** The incident page shows the timeline, error logs and recent CloudTrail events. The fix happens on your own system; Sirenus has no runbook.
7. **The alarm returns to OK.** The incident closes, the light turns green, and MTTA/MTTR are recorded.

## Features

- **Burn-rate detection.** CloudWatch alarms over two windows combine into one composite page alarm. An alarm that already has an open incident doesn't page again.
- **The Operator.** A deep Polly voice reads the severity, a one-line summary and the time elapsed. Press **1** to acknowledge or **9** to replay. Real calls go through Amazon Connect when `call_mode = "real"`. The default, `stub`, places no real call.
- **Automatic escalation.** Step Functions waits for an ack on a task token, one wait per tier (30 s each by default), then moves from tier 1 (primary) to tier 2 (secondary).
- **Physical beacon.** An ESP32 drives a WS2812B LED strip, or a single RGB LED with an optional buzzer. It gets its level over MQTT from AWS IoT Core and picks it up again from a retained message after a power cycle.
- **Control room.** A realtime dark dashboard: overview, incident timeline, error logs, recent CloudTrail events, an Ack button with a countdown, and a review screen with MTTA/MTTR.

### Severity levels

| Level | When | Beacon / virtual light | Sound (siren or buzzer) | Call |
| --- | --- | --- | --- | --- |
| 0 Quiet | SLOs fine | Green | — | — |
| 1 Whisper | Burn rate rising | Yellow, slow breathe | — | — |
| 2 Awake | Page threshold crossed | Red blink, 1 per second | First 30 s | Primary |
| 3 Lost control | No ack after the tier 1 wait | Red fast blink, about 3 per second | First 60 s | Secondary |

The virtual light also has two non-level states: **no data** (a dim white flash) and **offline** (blue, on and off). The beacon never flashes more than 3 times per second, and the control room screen never flashes.

### Drill scenarios

| Scenario | Inspired by | Fault (AWS FIS, checkout Lambda) | Pages on |
| --- | --- | --- | --- |
| The Regex | Cloudflare outage, 2019-07-02 | Every call fails | 5xx error rate |
| The Slow Morning | Slack outage, 2021-01-04 | Every call slowed by 1.5 s | p99 latency |

Each drill runs for at most 5 minutes. The Operator opens with a short retelling of the original story. To stop a drill early, click **End fault** in the control room.

## Architecture

```text
FIS / fault switch -> demo app (API Gateway + Lambda + Supabase)       [demo plugin]
  -> CloudWatch alarms -> composite page alarm
  -> EventBridge (ALARM / OK)
  -> CloudWatch adapter Lambda -> incident event (contracts/incident-event)
  -> Step Functions Standard                                           [core]
       |-> IoT Core (MQTT) -> ESP32 beacon
       |-> Connect + Polly call -> key 1 -> Ack API -> SendTaskSuccess
       |-> DynamoDB timeline -> API Gateway WebSocket -> control room
                                                          |-> virtual light  (BroadcastChannel)
                                                          |-> virtual phone  (BroadcastChannel)
                                                                -> Operator audio (Polly) [demo plugin]
                                                                -> key 1 -> Ack API
```

- **Waiting for an ack.** The state machine pauses on a task token, and the task timeout is the wait per tier. Acks from the phone, the virtual phone and the web all go through the same Ack API.
- **One table.** A single DynamoDB table holds everything: the partition key is the incident and each timeline event is one item.
- **Closing.** When the alarm returns to OK, the incident closes, escalation stops and the light turns green.
- **Virtual devices.** The virtual light and phone get their state from the control room tab, not from IoT or a socket of their own. No incident data or token crosses into those windows.

## Plug in any system, light up any device

Sirenus doesn't care what you run or what's on your desk. The core speaks two small, versioned contracts: one for incidents coming in, one for signals going out. Everything else plugs in around them.

- **Any system in.** If your system can raise a CloudWatch alarm, Sirenus can page on it. No SDK, no agent, no code change in your app. Using another tool, like Datadog, Grafana or your own health checks? Write a small adapter that sends one incident event, and the calls, escalation and control room work the same.
- **Any hardware out.** The beacon is just one client. Anything that can speak MQTT over TLS can follow the same signal: an ESP32 light, a desk siren, a smart bulb, a script on a laptop. Sirenus publishes one state and doesn't need to know which devices are listening.

### Hook up an alarm in a minute

1. **Name it** with the `sirenus-page-` prefix. That's the only thing Sirenus needs to start paging.
2. **Describe it** in plain words. The Operator reads the description aloud on the call, so keep it short (up to 140 characters).
3. **Optionally tag it** with `sirenus:logs` = your log group prefix. The incident page then shows the matching error logs next to the timeline.

Keep the alarm in the same AWS account and region as Sirenus. No SNS topic or alarm action needed.

## Deploy

Terraform is applied by hand with your own AWS credentials. Connect and Polly run in `us-east-1`.

1. **Build the core Lambdas:** `cd services && npm ci && npm run build`
2. **Apply the core:** `cd infra/core && terraform apply`. This writes `infra/outputs/core.json`. Useful variables:
   - `call_mode`: `stub` (default, no real call) or `real` (Amazon Connect dials the on-call).
   - `tier1_wait_seconds`, `tier2_wait_seconds`: how long each tier has to ack (default 30).
   - `page_alarm_prefix`: default `sirenus-page-`.
   - `manage_api_gateway_account`: set it to `false` if the account already has an API Gateway CloudWatch role in this region.
3. **Seed the roster:** `scripts/seed-roster.sh` creates the tier 1 and tier 2 roster items and the SSM phone number parameters. Put the real numbers in SSM, never in the repo.
4. **Optional: the demo app, drill and virtual phone.**
   - `cd demo-harness && npm ci && npm run build`
   - `cp infra/demo/terraform.tfvars.example infra/demo/terraform.tfvars`, then fill in `database_url` and `supabase_db_host`.
   - `cd infra/demo && terraform apply`
   - The drill is on by default (`drill_enabled = true`) and reads `infra/outputs/core.json`, so apply the core first. With `drill_enabled = false` you get only the demo app, with no drill and no virtual phone audio.
   - If you change `call_mode` in the core later, re-apply `infra/demo` so the control room picks it up.
5. **Create logins:** `scripts/add-operator.sh <email>` for yourself. `scripts/add-operator.sh --demo judge` creates the shared demo account; its password is stored only in SSM, and the script prints how to read it.
6. **Ship the control room:** `scripts/deploy-web.sh`, then open the `web_url` output. Allow pop-ups for the site so the virtual light and phone can open.

## Beacon firmware

The firmware lives in `firmware/` and builds with PlatformIO.

| Environment | Hardware |
| --- | --- |
| `esp32` (default) | ESP32 + WS2812B LED strip |
| `esp32_rgb` | ESP32 + one RGB LED + buzzer |
| `esp32_example`, `esp32_rgb_example` | Same builds with placeholder secrets, to compile without a real device |
| `native` | Host unit tests: `pio test -e native` |

1. `scripts/device-secrets.sh` writes `firmware/include/secrets.h` (Wi-Fi, IoT endpoint, certificates) from SSM.
2. `cd firmware && pio run -e esp32 -t upload` (or `-e esp32_rgb`). The serial monitor runs at 115200 baud.
3. Pins and polarity are set in `firmware/include/hardware.h`. Work through `firmware/HARDWARE_CHECKLIST.md` before the demo. Use a buzzer module or an NPN transistor; never wire a bare buzzer straight to a GPIO pin.

## sirenus-mcp (dev tool)

`mcp/` is a stdio MCP server that lets Kiro drive the dev core: `trigger_incident`, `get_timeline`, `ack_incident`, `resolve_incident`. It is registered in `.kiro/settings/mcp.json` and starts with `npx tsx mcp/src/index.ts`. It reads `infra/outputs/core.json` (override with `SIRENUS_OUTPUTS`) and signs requests with your default AWS credentials; it holds no secrets. When `call_mode` is `real`, `trigger_incident` is refused unless `confirmRealCall` is true. Runtime code never uses it. Run `cd mcp && npm ci && npx vitest run` for its tests.

## Tech stack

| Layer | Use |
| --- | --- |
| Infrastructure | Terraform |
| Backend | TypeScript on AWS Lambda (Node 22) |
| Orchestration | AWS Step Functions Standard |
| Data | Amazon DynamoDB; Supabase Postgres for the demo app |
| Realtime | API Gateway WebSocket |
| Frontend | React + Vite + Mantine |
| Auth | Amazon Cognito |
| Voice | Amazon Connect + Amazon Polly (calls, drill intros, virtual phone audio) |
| Beacon | ESP32, WS2812B strip or RGB LED + buzzer, PlatformIO, MQTT on AWS IoT Core |
| Chaos | AWS FIS |
| Tests | Vitest, Step Functions TestState API |
| CI | GitHub Actions |

## License

[MIT](LICENSE)
