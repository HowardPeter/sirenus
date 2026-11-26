---
name: breakdown-module
description: Write a Vietnamese "primer" (docs/primers/<module>-<title>.primer.md) that explains a Sirenus module (m2, m3, m4, m6...) at low level — background knowledge plus the exact runtime flow — so the owner can understand it. Use when asked to break down / explain a module.
argument-hint: <module> (e.g. m2, m3, m4, m6)
model: sonnet
---

# Breakdown module → primer

## Input
**Module** (required): `m2`, `m3`, `m4`, `m6`... Missing → ask. Normalize to lowercase.

## Step 1 — Collect sources (no subagent)
Read in this order, and stop widening once the runtime flow is clear. Skip anything already read in this conversation.
1. `docs/briefs/<module>-*.md` (app + `-infra`) and `docs/specs/<spec>.md` if it exists; fall back to `.kiro/specs/<spec>/design.md` only when there is no summary.
2. The README of each contract the brief names.
3. The code files the brief/design name (`services/…`, `infra/core/*.tf`, `firmware/`, `web/`), and only the tests needed to confirm a behavior.
4. Implementation Handbook (Claude Docs doc `20cc7361-4464-49ba-997a-38ee407800bc`; load the Claude Docs `read` tool via ToolSearch) or the golden-path section of `PROJECT_CONTEXT.local.md` only to check the golden-path steps; Handbook wins if they disagree.
Note every gap between Handbook/brief/spec/code as you go (code wins; flag it). Nothing found for the module → stop and ask.

## Step 2 — Pick the title
`<module-title>` = 1–2 kebab-case words for the module's core tech/idea (e.g. `m6-iot`, `m4-voice`). File: `docs/primers/<module>-<title>.primer.md`. If a primer for the module exists → update it, don't duplicate.

## Step 3 — Write (Vietnamese, aim for ≤ 400 lines)
Keep English for code identifiers, AWS service names, and field names. Model the structure on `docs/primers/m6-iot.primer.md`:
1. `# M<n> <Name>: kiến thức nền và cơ chế hoạt động` + 2–3 lines: module does what, in which golden-path step.
2. **Phần A. Kiến thức nền** — every concept the owner needs before reading the code (protocols, AWS services, libraries, patterns). For each: what it is, why this module needs it, the one gotcha that matters here.
   Only concepts this module's code actually uses; 3–6 lines each.
3. **Phần B. Cơ chế ở low level**:
   - Components and files (table: file → role).
   - Messages/data on the wire: real payload/item shapes from the contract and code, never invented fields.
   - Infra: resources, IAM, triggers, outputs Kiro reads.
   - One incident end to end: numbered steps with timing, who calls whom (ASCII sequence diagram welcome).
   - State/ordering rules, idempotency, retries, races and how they are resolved.
   - "Nếu… thì…" table: failure scenarios → behavior.
   - ...
4. **Chỗ chưa khớp / câu hỏi mở** — gaps between brief, spec, and code.
5. **Thuật ngữ** — glossary table.

Cite sources as relative links (`[iot.tf](../../infra/core/iot.tf)`). Explain *why*, not just *what*. Don't edit any other file.

## Step 4 — Report
Reply with the file path, a 3–5 line summary, and the open questions found.
