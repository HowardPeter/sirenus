// Static scan for Property 9 (escalation-engine Requirements 8.2, 9.4):
// no engine or handler source reads SSM secrets, and no log call carries `summary` or `details`.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const servicesDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// voice-operator: also the Flow_Lambda and the shared modules (Script_Builder, Voice_Config, budget, signer).
const SCOPE = [
  "engine",
  "ack-api",
  "notify-light",
  "notify-call",
  "mark-wait-ended",
  "ingest",
  "operator-flow-ack",
  "shared",
  // control-room-ui
  "web-read",
  "web-context",
  "ws-authorizer",
  "ws-connect",
  "ws-push",
] as const;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      walk(path, out);
    } else if (/\.(ts|mts)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) {
      out.push(path);
    }
  }
  return out;
}

const rel = (file: string) => relative(servicesDir, file).split(sep).join("/");
const sources = SCOPE.flatMap((folder) => walk(join(servicesDir, folder)));

// ---- SSM ------------------------------------------------------------------------------

const SSM_PATTERN = /client-ssm|\bSSMClient\b|\bGetParameters?(?:ByPath)?Command\b|\bWithDecryption\b/;

function ssmUses(text: string): string[] {
  const m = text.match(SSM_PATTERN);
  return m ? [m[0]] : [];
}

// ---- log calls ------------------------------------------------------------------------

const LOG_START = /\b(?:logInfo|logWarn|logError|console\.(?:log|warn|error|info|debug))\s*\(/g;
const FORBIDDEN_FIELD = /\b(?:summary|details)\b/;

/** Argument text of every log call: from the opening parenthesis to its match (string contents skipped). */
function logCallArguments(text: string): string[] {
  const calls: string[] = [];
  for (const start of text.matchAll(LOG_START)) {
    const open = (start.index ?? 0) + start[0].length;
    let depth = 1;
    let i = open;
    while (i < text.length && depth > 0) {
      const ch = text[i] as string;
      if (ch === '"' || ch === "'" || ch === "`") {
        i++;
        while (i < text.length && text[i] !== ch) i += text[i] === "\\" ? 2 : 1;
      } else if (ch === "(") depth++;
      else if (ch === ")") depth--;
      i++;
    }
    calls.push(text.slice(open, i - 1));
  }
  return calls;
}

/** The argument text with string literals blanked, so a msg such as "summary_ok" is not a field. */
function withoutStrings(args: string): string {
  return args.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g, '""');
}

function forbiddenLogFields(text: string): string[] {
  return logCallArguments(text).filter((args) => FORBIDDEN_FIELD.test(withoutStrings(args)));
}

describe("no phone data scan (Requirements 8.2, 9.4)", () => {
  it("scans every scoped folder", () => {
    expect(sources.length).toBeGreaterThan(15);
    for (const folder of SCOPE) {
      expect(sources.some((f) => rel(f).startsWith(`${folder}/`)), folder).toBe(true);
    }
  });

  // voice-operator: only notify-call (the real call fork) may read SSM. The scan also covers operator-flow-ack and shared.
  it("reads no SSM parameter outside notify-call", () => {
    const found = sources
      .filter((f) => !rel(f).startsWith("notify-call/"))
      .flatMap((f) => ssmUses(readFileSync(f, "utf8")).map((u) => `${rel(f)}: ${u}`));
    expect(found).toEqual([]);
  });

  it("depends on the SSM client package only for notify-call", () => {
    const pkg = JSON.parse(readFileSync(join(servicesDir, "package.json"), "utf8")) as Record<string, unknown>;
    const deps = Object.keys({
      ...((pkg["dependencies"] as object | undefined) ?? {}),
      ...((pkg["devDependencies"] as object | undefined) ?? {}),
    });
    expect(deps.filter((d) => /client-ssm/.test(d))).toEqual(["@aws-sdk/client-ssm"]);
    const importers = sources.filter((f) => /client-ssm/.test(readFileSync(f, "utf8")));
    expect(importers.every((f) => rel(f).startsWith("notify-call/"))).toBe(true);
  });

  it("logs neither summary nor details", () => {
    const found = sources.flatMap((f) =>
      forbiddenLogFields(readFileSync(f, "utf8")).map((args) => `${rel(f)}: ${args.replace(/\s+/g, " ").slice(0, 80)}`),
    );
    expect(found).toEqual([]);
  });

  it("finds log calls to scan", () => {
    const total = sources.reduce((n, f) => n + logCallArguments(readFileSync(f, "utf8")).length, 0);
    expect(total).toBeGreaterThan(20);
  });

  it("detects violations in synthetic sources", () => {
    expect(ssmUses('import { SSMClient } from "@aws-sdk/client-ssm";')).not.toEqual([]);
    expect(ssmUses("new GetParameterCommand({ Name, WithDecryption: true })")).not.toEqual([]);
    expect(ssmUses('import { x } from "./roster";')).toEqual([]);
    expect(forbiddenLogFields('logInfo("m", { incidentId, summary: event.summary });')).toHaveLength(1);
    expect(forbiddenLogFields("console.log(JSON.stringify({ msg, details }))")).toHaveLength(1);
    expect(forbiddenLogFields('logInfo("summary_ok", { incidentId });\nconst summary = 1;')).toEqual([]);
    expect(forbiddenLogFields('logWarn("m", { a: f(x) }); const details = {};')).toEqual([]);
  });
});
