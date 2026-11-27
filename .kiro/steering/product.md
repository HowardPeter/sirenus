---
inclusion: always
---

# Product: Sirenus

Sirenus is AWS incident alerting built for Kiroween 2026 (Frankenstein category, solo). When an alarm fires, it lights a physical beacon and phones the on-call with a Polly voice ("The Operator"). If nobody acks, it escalates to the next person. A Nightmare Drill mode breaks a demo app with AWS FIS and scores how fast people respond.

Full agent context: #[[file:PROJECT_CONTEXT.local.md]]. If it disagrees with the Implementation Handbook, the Handbook wins.

## Users

- **On-call engineer:** gets the call, presses 1 to ack, works the incident from the control room.
- **Judges:** have no phone or beacon, so they use the virtual phone and virtual light in the web UI.

## Core rules

- **Golden path is the yardstick.** If a change doesn't serve one of the 7 steps below, it waits. Items marked LATER or DROPPED in `PROJECT_CONTEXT.md` are not built.
- **Plugin first.** The core only talks through `contracts/incident-event`. The target app, FIS and load gen are demo props. Deleting `infra/demo/` and `demo-harness/` must leave the core deployable and accepting fake events. This is what makes it a real tool and not a demo.
- **Fear is data.** Every effect (light, UI color, status text) is driven by burn rate and time-without-ack. Nothing random, so drills are repeatable and scores are fair.
- **Don't invent incident event fields.** The schema in `contracts/incident-event` is the only source. If a field is missing, ask the owner to bump the contract.

## Golden path

1. Click **Start Drill**. FIS or the fault switch breaks the target app while load gen keeps traffic flowing.
2. The burn-rate alarm goes to ALARM. The light turns yellow, then red.
3. Step Functions opens an incident, sets the light to red, and The Operator calls the primary.
4. Nobody answers. On timeout the secondary is called and the UI goes to level 3.
5. The secondary presses **1**. Escalation stops; the timeline records who acked and when.
6. The on-call checks the timeline, error logs and recent CloudTrail events, then fixes the cause on their own system. Remediation is outside Sirenus; no runbook.
7. The alarm returns to OK, the light turns green, and the dashboard shows MTTA/MTTR.

Speed target: alarm → light change and alarm → call start, each under 60 s.

## Terms

- **Incident:** one record, opened by a page, closed when the alarm returns to OK. One open incident per alarm (no duplicates).
- **Ack:** pressing 1 on the call or clicking Ack on the web. Both go through the same Ack API. Stops escalation.
- **Timeline:** append-only events per incident. MTTA = alarm → ack. MTTR = alarm → OK.
- **Beacon / virtual light:** the ESP32 light and its web copy. Same state, same source.

## Levels

| Level | When | Beacon | Call | UI |
| --- | --- | --- | --- | --- |
| 0 Quiet | SLOs fine | Green | — | Light, green accent |
| 1 Whisper | Burn rate rising | Yellow, slow breathe | — | Light, yellow accent |
| 2 Awake | Page threshold crossed | Red blink | Primary | Light, red accent, ack countdown |
| 3 Lost control | No ack after timeout | Red fast blink | Secondary | Solid red status bar, red-tinted page, side facts hidden (navigation stays) |

The beacon flashes at most 3 times per second. The screen never flashes (accessibility and photosensitivity).

## Out of scope (DROPPED)

SMS of any kind, Nova Sonic / Lex / voice conversation, key 2 or "call next", rotations, overrides, multiple teams, RBAC, ML anomaly detection, non-AWS sources, inbound calls, Playwright, using `sirenus-mcp` at runtime.
