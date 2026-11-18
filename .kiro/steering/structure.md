---
inclusion: always
---

# Repo structure and workflow

## Boundaries

- **Core vs demo:** `services/`, `web/`, `infra/core/` are the core. `demo-harness/` and `infra/demo/` are props. Core code must never import from or depend on demo code. Check: deleting the demo folders leaves the core deployable.
- **Contract is the seam:** code that crosses core ↔ adapter uses the generated types from `contracts/`. Don't redefine event shapes locally.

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

- TypeScript strict mode, Node 22.
- `services/` layout: one Lambda handler per folder (`services/<handler>/`). Shared code goes in `services/shared/` (logging, validation) and `services/engine/` (escalation logic). The state machine ASL is in `services/state-machine/`. Tests mirror the handlers under `services/tests/<handler>/*.test.ts`, with helpers in `services/tests/support/`.
- All UI status-line templates live in one file, one template per timeline event type (e.g. `Called {name} ({role}) at {time}.`).
- UI levels: set `data-level="0..3"` on the root, with one set of CSS variables per level. Per level, only color, layout and the status line change.
- Commit trailer: `Agent: kiro`.
