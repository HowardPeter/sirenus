// Core-independence and naming scan (escalation-engine Requirements 9.2, 9.5).
// 9.2: the engine and the handlers never import demo code and never name a demo alarm.
// 9.5: "level" is only severity, "tier" is only on-call position, in every exposed name.
// The banned strings are built by concatenation so this file does not match its own scan
// (guard.test.ts scans all of services/ for the same strings).
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const servicesDir = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoRoot = resolve(servicesDir, "..");
const SELF = fileURLToPath(import.meta.url);

const SCOPE = [
  "engine",
  "ack-api",
  "notify-light",
  "notify-call",
  "mark-wait-ended",
  "state-machine",
  "tests/engine",
  "tests/ack-api",
  "tests/notify-light",
  "tests/notify-call",
  "tests/mark-wait-ended",
  "tests/state-machine",
  "tests/support",
] as const;

const DEMO_FOLDER = "demo" + "-harness";
const DEMO_INFRA = "infra" + "/demo";
// Demo alarm names come from the M2 brief in docs/briefs: the demo page alarm uses a fixed prefix and a checkout suffix.
// The contract examples use the neutral `sirenus-dev-target-page`, which stays allowed.
const DEMO_ALARM_DENYLIST = ["sirenus" + "-page-", "demo" + "-checkout"];

const SOURCE_EXT = [".ts", ".mts", ".mjs", ".js", ".json"];

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      walk(path, out);
    } else if (entry.isFile() && SOURCE_EXT.some((ext) => entry.name.endsWith(ext)) && path !== SELF) {
      out.push(path);
    }
  }
  return out;
}

function scopedFiles(): string[] {
  return SCOPE.flatMap((folder) => walk(join(servicesDir, folder)));
}

const isTest = (file: string) => /\.test\.ts$/.test(file);
const rel = (file: string) => relative(servicesDir, file).split(sep).join("/");

// ---- 9.2 ------------------------------------------------------------------------------

const SPECIFIER = /\b(?:from|import|require)\s*\(?\s*(['"`])([^'"`\r\n]+)\1/g;

/** Offending import specifiers of one file: relative paths into demo folders, or demo folders by name. */
function demoImports(file: string, text: string): string[] {
  const bad: string[] = [];
  for (const match of text.matchAll(SPECIFIER)) {
    const specifier = match[2] ?? "";
    if (specifier.includes(DEMO_FOLDER) || specifier.includes(DEMO_INFRA)) {
      bad.push(specifier);
      continue;
    }
    if (specifier.startsWith(".")) {
      const target = resolve(dirname(file), specifier);
      const demoDirs = [resolve(repoRoot, DEMO_FOLDER), resolve(repoRoot, DEMO_INFRA)];
      if (demoDirs.some((d) => target === d || target.startsWith(d + sep))) bad.push(specifier);
    }
  }
  return bad;
}

function demoNames(text: string): string[] {
  return [DEMO_FOLDER, DEMO_INFRA, ...DEMO_ALARM_DENYLIST].filter((name) => text.includes(name));
}

describe("core independence (Requirements 9.2)", () => {
  const files = scopedFiles();

  it("scans every scoped folder", () => {
    expect(files.length).toBeGreaterThan(20);
    for (const folder of SCOPE) {
      expect(files.some((f) => rel(f).startsWith(`${folder}/`)), folder).toBe(true);
    }
  });

  it("has no import from demo code, relative or by name", () => {
    const found = files
      .filter((f) => /\.(ts|mts|mjs|js)$/.test(f))
      .flatMap((f) => demoImports(f, readFileSync(f, "utf8")).map((s) => `${rel(f)}: ${s}`));
    expect(found).toEqual([]);
  });

  it("names no demo folder and no demo alarm", () => {
    const found = files.flatMap((f) => demoNames(readFileSync(f, "utf8")).map((n) => `${rel(f)}: ${n}`));
    expect(found).toEqual([]);
  });

  it("detects violations in synthetic sources", () => {
    const f = join(servicesDir, "engine", "x.ts");
    expect(demoImports(f, `import a from "../../${DEMO_FOLDER}/src/a";`)).toHaveLength(1);
    expect(demoImports(f, `const a = await import("../../${DEMO_INFRA}/outputs.json");`)).toHaveLength(1);
    expect(demoImports(f, `import a from "${DEMO_FOLDER}";`)).toHaveLength(1);
    expect(demoImports(f, `import a from "./open"; import b from "vitest";`)).toEqual([]);
    expect(demoNames(`const n = "${DEMO_ALARM_DENYLIST[0]}x";`)).toEqual([DEMO_ALARM_DENYLIST[0]]);
    expect(demoNames(`"sirenus-dev-target-page"`)).toEqual([]);
  });
});

// ---- 9.5 ------------------------------------------------------------------------------

// A name that joins the two words says one is the other.
const MIXED_NAME = /\b\w*(?:tier[_-]?level|level[_-]?tier)\w*\b/i;
const EXPORT_NAME =
  /\bexport\s+(?:declare\s+)?(?:async\s+)?(?:const|let|function\*?|class|type|interface|enum)\s+(\w+)/g;
const LOG_CALL = /\blog(?:Info|Warn|Error)\(\s*(["'`])[^"'`]+\1\s*,\s*\{([^}]*)\}/g;

/** Heuristic findings for one non-test source file. */
function namingViolations(name: string, text: string): string[] {
  const found: string[] = [];
  const mixed = text.match(MIXED_NAME);
  if (mixed) found.push(`${name}: mixed name ${mixed[0]}`);

  for (const m of text.matchAll(EXPORT_NAME)) {
    const id = m[1] ?? "";
    if (/tier/i.test(id) && /level/i.test(id)) found.push(`${name}: export ${id}`);
  }
  // Severity is never stored in a tier field, and a tier never in a level field.
  if (/\btier\s*:\s*(?:\w+\.)?(?:level|lightLevel)\b/.test(text)) found.push(`${name}: tier set from a level`);
  if (/\blevel\s*:\s*(?:\w+\.)?tier\b/.test(text)) found.push(`${name}: level set from a tier`);
  // Log fields: severity is `lightLevel`, never a bare `level`.
  for (const m of text.matchAll(LOG_CALL)) {
    if (/(?:^|[,{])\s*level\s*(?::|,|$)/.test(m[2] ?? "")) found.push(`${name}: bare level log field`);
  }
  // Timeline event variants carry `lightLevel`, never `level`.
  if (basename(name) === "timeline.ts") {
    for (const line of text.split("\n")) {
      if (/\btype:\s*"/.test(line) && /\breadonly level\b/.test(line)) found.push(`${name}: timeline field level`);
    }
  }
  return found;
}

describe("level and tier naming (Requirements 9.5)", () => {
  const sources = scopedFiles().filter((f) => !isTest(f));

  it("uses no mixed level/tier names, bare log level fields or crossed assignments", () => {
    const found = sources
      .filter((f) => /\.(ts|mts)$/.test(f))
      .flatMap((f) => namingViolations(rel(f), readFileSync(f, "utf8")));
    expect(found).toEqual([]);
  });

  it("uses only tier values 1 and 2 and level values 2 and 3 in the state machine", () => {
    const asl = sources.find((f) => f.endsWith("escalation.asl.json"));
    expect(asl).toBeDefined();
    const text = readFileSync(asl as string, "utf8");
    const tiers = [...text.matchAll(/"tier"\s*:\s*(\d+)/g)].map((m) => m[1]);
    const levels = [...text.matchAll(/"level"\s*:\s*(\d+)/g)].map((m) => m[1]);
    expect(tiers.length).toBeGreaterThan(0);
    expect(levels.length).toBeGreaterThan(0);
    expect(tiers.every((v) => v === "1" || v === "2")).toBe(true);
    expect(levels.every((v) => v === "2" || v === "3")).toBe(true);
    expect(MIXED_NAME.test(text)).toBe(false);
  });

  it("flags synthetic violations and accepts the conventions", () => {
    expect(namingViolations("a.ts", "const tierLevel = 1;")).toHaveLength(1);
    expect(namingViolations("a.ts", "const x = { levelTier: 1 };")).toHaveLength(1);
    expect(namingViolations("a.ts", "export interface TierLevelInput {}")).not.toHaveLength(0);
    expect(namingViolations("a.ts", "const x = { tier: event.level };")).toHaveLength(1);
    expect(namingViolations("a.ts", "const x = { level: tier };")).toHaveLength(1);
    expect(namingViolations("a.ts", 'logInfo("m", { incidentId, level });')).toHaveLength(1);
    expect(namingViolations("timeline.ts", '| { readonly type: "light_set"; readonly level: 1 }')).toHaveLength(1);
    expect(namingViolations("a.ts", 'logInfo("m", { incidentId, lightLevel: 2, tier });')).toEqual([]);
    expect(namingViolations("a.ts", "set: { level: 3, tierStage: 'tier2' }")).toEqual([]);
  });
});
