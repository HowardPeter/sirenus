---
name: review-spec
description: Review a Kiro spec (requirements/design/tasks) — summarize it, find flaws (broken mechanisms, wrong requirements, contract drift), and write a fix prompt for Kiro. Use when asked to review a spec under .kiro/specs/.
argument-hint: <spec-path> [yes|no] [requirements|design|tasks ...]
model: opus
---

# Review Kiro spec

## Input
1. **Spec path** (required), e.g. `.kiro/specs/demo-harness/`. Missing → ask.
2. **Summary** (optional): `yes` or `no` — whether to generate the summary file (Step 1). Default: `no`.
3. **Files** (optional): any of `requirements`, `design`, `tasks`. Default: every file present in the spec folder.

Match arguments by value, not position: `yes`/`no` is the Summary flag, `requirements`/`design`/`tasks` are Files.

## Step 0 — Check context
Spec review needs the source of truth. Use what this conversation already has (brief, decisions discussed); don't re-read files already read here. Otherwise read only: the matching `docs/briefs/*<module>*.md`, the README of each contract the brief names, and the golden-path section of `PROJECT_CONTEXT.local.md` (grep for it, don't read the whole file). Open `.kiro/steering/` files only to check a specific rule.
If this is a new/unrelated conversation and no matching brief or contract is found → **stop and ask** the user for the brief or related docs. Don't guess intent.

## Step 1 — Summarize
**Summary = `no`** → skip this step: don't write, read or edit `docs/specs/<spec-name>.md`, and don't summarize in chat. Read the chosen spec files and review them in full in Step 2.

Summary = `yes`: summarize only the files chosen in Input, so the reader knows them without opening them. Keep every main point.
- **Requirements**: every Requirement → its title + acceptance criteria, ≤ 5 bullets each.
- **Design**: every `##` section → ≤ 6 bullets each.
- **Tasks**: every task → 1–2 lines (what it builds, files, linked requirements, dependencies).

If `docs/specs/<spec-name>.md` already exists, this is a re-review: only re-read and re-summarize the spec files modified after it (compare mtimes), edit just those sections in place, and in Step 2 check only the changed parts plus their links to the rest. Otherwise write the full summary to `docs/specs/<spec-name>.md`.

## Step 2 — Find problems
Check against the brief/contract/steering, and across the three files:
- **Mechanism bugs**: race conditions, missing retry/idempotency, wrong state transitions, timeouts, unhandled error paths.
- **Wrong/missing requirements**: contradicts brief or golden path; out of scope (LATER/DROPPED); untestable acceptance criteria.
- **Contract drift**: invented event fields or names not in `contracts/`.
- **Rule violations**: plugin-first (core depends on demo), randomness instead of burn rate/time-without-ack, secrets outside SSM, Kiro tasks touching `infra/`.
- **Consistency**: requirement without design/task, task without requirement, wrong task order/dependencies.

List each issue as: `[severity: high|med|low] file:section — problem — why it matters (cite brief/contract)`, one line each. Only real issues; say "none found" if clean. Don't restate the summary in chat; if Step 1 ran, point to the summary file instead.

## Step 3 — Fix prompt
If issues exist, write one copy-paste prompt for Kiro in a fenced block:
- Spec path and files to change.
- Numbered fixes, each: location → what is wrong → expected change (reference brief/contract).
- Constraints: keep contract, don't add scope, keep requirement↔design↔task traceability.

Don't edit the spec yourself — specs belong to Kiro.
Output language: Vietnamese
