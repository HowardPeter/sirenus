# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Sirenus: AWS incident alerting (Kiroween 2026 hackathon). Alarm → Step Functions → physical/virtual beacon + Polly phone call → escalation until ack. Full context: `PROJECT_CONTEXT.md` (the Implementation Handbook wins if they disagree). Product/tech rules: `.kiro/steering/`.

## Task boundary (read first)

Claude Code may edit **only**:

- `infra/` (Terraform), plus the infra side of `demo-harness/`
- `.github/`, `docker/`, `scripts/` (CI, images, `golden-path`, seed data)
- `docs/` (briefs in `docs/briefs/`, README)

Everything else is read-only for Claude Code:

- `services/`, `web/`, `firmware/`, `mcp/`, `.kiro/specs/`, `demo-harness/` app code → **Kiro**. For a change or bug there, write a brief or a repro; don't edit.
- `contracts/`, `.kiro/steering/`, `CLAUDE.md` → **The owner**.
- **Never write Kiro specs**, only briefs (goal, module, contract, done-when). Judges score `.kiro/`.
- Don't invent incident event fields; the contract in `contracts/incident-event` is the only source.
- Write infra outputs (ARNs, URLs) to a file Kiro reads.

## Rules

- **Golden path is the yardstick** (7 steps in `PROJECT_CONTEXT.md`). Anything outside it, or marked LATER/DROPPED there, waits.
- **Plugin first:** the core talks only through `contracts/incident-event`. Deleting `infra/demo` and `demo-harness/` must leave the core deployable and accepting fake events.
- **Fear is data:** every effect is driven by burn rate and time-without-ack. Nothing random.
- Deploy to **dev only** with the least-privilege profile; demo deploys only via CI. Dev and demo share one account, separated by Terraform state, name prefix and `env` tag.
- Ask the owner before deleting resources, `terraform destroy`, or force-pushing. Only the owner merges to `main`.
- Secrets, phone numbers, Connect ARN, IoT certs go in SSM. OIDC only, no static keys.
- Commit trailer: `Agent: claude-code`.

## Stack and tests

Terraform; TypeScript Lambdas on Node 22; Step Functions Standard; one DynamoDB table (partition key = incident, one item per timeline event); API Gateway HTTP + WebSocket; React + Vite; Connect + Polly in us-east-1; IoT Core; FIS; GitHub Actions.

- Terraform checks: `terraform fmt`, tflint, checkov.
- Unit + contract tests: Vitest. State machine (3 branches: ack L1, ack L2, no ack): Step Functions TestState API.
- E2E: `scripts/golden-path` replays steps 2–7 via the HTTP API and AWS SDK and prints alarm → light and alarm → call times (target < 60 s each). Real phone key presses are tested by hand.
