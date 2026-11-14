---
inclusion: always
---

# Repo structure and ownership

Each folder has one owner. To change a folder you don't own, open an issue or ask for a brief. Don't edit it directly. This keeps the Kiro / Claude Code split clean, and judges score the `.kiro/` folder.

| Path | What | Owner |
| --- | --- | --- |
| `contracts/` | Incident event JSON Schema (versioned) + generated TS types | Owner (Phuoc) |
| `.kiro/steering/` | Steering files (this folder) | Owner; Kiro may propose changes |
| `.kiro/specs/` | One spec per subsystem, plus bugfix specs | Kiro |
| `services/` | Lambdas: adapter, escalation, ack API, IoT, voice | Kiro |
| `web/` | Control room UI, virtual light, virtual phone | Kiro |
| `firmware/` | ESP32 beacon (PlatformIO) | Kiro |
| `mcp/` | `sirenus-mcp` server | Kiro |
| `demo-harness/` | Target app, load gen, FIS templates | Kiro (code), Claude Code (infra) |
| `infra/core/`, `infra/demo/` | Terraform | Claude Code |
| `.github/`, `docker/`, `scripts/` | CI, images, `golden-path`, seed data | Claude Code |
| `docs/` | Briefs (`docs/briefs/`), README | Claude Code |
| `CLAUDE.md` | Claude Code rules | Owner |

## Boundaries

- **Core vs demo:** `services/`, `web/`, `infra/core/` are the core. `demo-harness/` and `infra/demo/` are props. Core code must never import from or depend on demo code. Check: deleting the demo folders leaves the core deployable.
- **Contract is the seam:** code that crosses core ↔ adapter uses the generated types from `contracts/`. Don't redefine event shapes locally.
- **Kiro never edits Terraform.** If a spec needs a new resource, permission or output, note it in the spec and ask Claude Code.

## Specs

One spec per subsystem, named after the module:

| Spec | Module |
| --- | --- |
| `demo-harness` | M1 Target app |
| `escalation-adapter` | M2 Detection (code side) |
| `escalation-engine` | M3 Escalation |
| `voice-operator` | M4 The Operator |
| `beacon-firmware` | M6 Beacon |
| `control-room-ui` | M7 Control room |
| `drill-engine` | M8 Nightmare Drill |

Briefs from Claude Code in `docs/briefs/` (goal, module, contract, done-when) are the input for a new spec. Bugs in Kiro's area get a bugfix spec from Claude Code's repro.

## Workflow

1. Claude Code writes a brief.
2. Kiro writes the spec; the owner approves requirements and design.
3. Kiro codes on `feat/<spec>`.
4. Claude Code reviews the diff and runs the tests; only the owner merges to `main`.

## Conventions

- TypeScript strict mode. One Lambda handler per folder under `services/`, with its tests next to it (`*.test.ts`).
- All UI status-line templates live in one file, one template per timeline event type (e.g. `Called {name} ({role}) at {time}.`).
- UI levels: set `data-level="0..3"` on the root, with one set of CSS variables per level. Per level, only color, layout and the status line change.
- Commit trailer: `Agent: kiro`.
