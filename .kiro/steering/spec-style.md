---
inclusion: always
---

# Spec style

Specs are read by judges and by Kiro in later sessions. Long specs cost context and break task runs, so keep them short. Size the spec to the change: a bugfix gets a bugfix spec, not a feature spec.

## One fact, one place

- Each fact lives in one place. Elsewhere, refer to it by requirement ID, section name or path. Don't paraphrase it.
- Facts already in `contracts/`, `.kiro/steering/`, `CLAUDE.md` or `PROJECT_CONTEXT.md` are never restated. Link them with `#[[file:...]]` or by path.
- Event fields come only from `contracts/incident-event`. Specs never copy the schema or its types.

## requirements.md (≤ 150 - 160 lines)

- The extra ~10 lines in the budget are for the mandatory section names (e.g. `#### Acceptance Criteria`). Never drop them to save lines.
- Observable behaviour only, written as EARS: `WHEN / WHILE / IF … THEN … the <system> SHALL …`. One behaviour per criterion.
- Numbers that are product behaviour are allowed (timeouts, size limits, retry counts, which status codes are retried). Regexes, library options, versions, file layout and algorithms are not.
- About 8 criteria per requirement at most. Merge requirements that state the same rule.
- No requirements about tests, tooling, the build, or the content of design.md. Those go in tasks.md.
- Glossary: only domain terms a reader needs. No entries for code symbols.
- No contradictions. Resolve any conflict between requirements here, before you write design.md.

## design.md (≤ 300 - 310 lines)

- The extra ~10 lines in the budget are for the mandatory section names. Never drop them to save lines.
- Decisions and the reason for each. Prose, not code.
- No function signatures, interface blocks, algorithm steps or regexes. A short diagram is fine.
- Condense, don't drop: every decision keeps one line with its reason. Exact details (regexes, key lists, check order) live in code and are pinned by tests; the design names the decision and points to the file.
- Only one kind of table is allowed: a catalogue that another module consumes, such as log `msg` names or env vars. Never a dependency or version table; versions live in `package.json`.
- Correctness properties: one line each, ending with the requirement IDs, e.g. `P3: a duplicate dedupKey never starts a second execution (2.1, 2.4)`.
- Testing strategy: at most about 10 lines covering what is tested at which layer. The test list itself is in tasks.md.
- Open questions: only ones that need the owner to decide. Name the decision, and keep it under 5 items.

## tasks.md

- One task per file or behaviour. Each task ends with `_Requirements: x.y_`.
- Tasks point to the design. They don't re-describe algorithms.
- No Notes section and no repeated working rules (branch, commit trailer, ownership).

## Never in any spec file

- Research notes, "reflection", prework, rephrasing disclaimers, or other meta-commentary.
- Requests to other owners, such as infra for Claude Code. Write those as a brief in `docs/briefs/`, or as a note to the owner.
- Secrets, phone numbers or ARNs.

Kiro tool state (`tasks.meta.json`, `.config.kiro`) is exempt from these rules and line budgets.

## When the budget is tight

- Never merge behaviours to fit a line or criteria budget. If a requirement needs more than ~8 criteria, split the requirement; if the file goes over budget, split the spec. A long criterion with "and then", "in this order" or two IF branches is two criteria.
- Line budgets measure size, not density: one criterion per line, one sentence per criterion where possible.

## Never cut for length

- Every state a behaviour depends on is named, including "none" (e.g. no live wait, closed, already acked). An undefined state is a bug, not brevity.
- Concurrency and ordering decisions that make the system correct (conditional writes, races, idempotency keys, what runs before what) stay in design.md with their reason. "Lives in code" is for exact details only: regexes, key lists, field names.
