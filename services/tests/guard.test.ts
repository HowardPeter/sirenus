import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { findViolations, SCANNED_EXTENSIONS } from "../guard-scan";

// Banned strings are built by concatenation so this file does not match its own scan.
const DEMO = "demo" + "-harness";
const PREFIX = "sirenus" + "-page-";

const servicesDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = resolve(servicesDir, "..");

function loadServicesFiles(dir: string, out: Map<string, string>): Map<string, string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === "dist") continue;
      loadServicesFiles(path, out);
    } else if (entry.isFile() && path !== join(servicesDir, "tests", "guard.test.ts")) {
      const lower = entry.name.toLowerCase();
      if (SCANNED_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
        out.set(path, readFileSync(path, "utf8"));
      }
    }
  }
  return out;
}

describe("static guard over services/ (Requirements 16.1, 16.2, 15.4)", () => {
  it("finds no demo reference or forbidden import under services/", () => {
    const files = loadServicesFiles(servicesDir, new Map());
    expect(files.size).toBeGreaterThan(0);
    expect(files.has(join(servicesDir, "tests", "guard.test.ts"))).toBe(false);
    expect(findViolations(files, repoRoot)).toEqual([]);
  });
});

describe("findViolations on synthetic maps (Requirement 16.3)", () => {
  const file = (name: string) => join(servicesDir, name);

  it("names a file containing the demo folder name", () => {
    const bad = file("ingest/leak.ts");
    const result = findViolations(new Map([[bad, `const x = "${DEMO}/src";`]]), repoRoot);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ file: bad, kind: "banned-string", detail: DEMO });
  });

  it("names a file containing the demo alarm prefix", () => {
    const bad = file("cloudwatch-adapter/fixtures/a.json");
    const result = findViolations(new Map([[bad, `{"AlarmName":"${PREFIX}checkout"}`]]), repoRoot);
    expect(result).toEqual([{ file: bad, kind: "banned-string", detail: PREFIX }]);
  });

  it("scans every listed extension", () => {
    const files = new Map(
      SCANNED_EXTENSIONS.map((ext) => [file(`x${ext}`), PREFIX] as const),
    );
    const named = findViolations(files, repoRoot).map((v) => v.file).sort();
    expect(named).toEqual([...files.keys()].sort());
  });

  it("ignores other extensions", () => {
    expect(findViolations(new Map([[file("notes.txt"), DEMO]]), repoRoot)).toEqual([]);
  });

  it("does not ban the neutral alarm name sirenus-dev-target-page", () => {
    const ok = file("cloudwatch-adapter/fixtures/b.json");
    const text = '{"alarmName":"sirenus-dev-target-page"}';
    expect(findViolations(new Map([[ok, text]]), repoRoot)).toEqual([]);
  });

  it.each([
    ["static import", `import { a } from "../../${DEMO}/src/a";`],
    ["export from", `export * from "../../${DEMO}/src/a";`],
    ["side-effect import", `import "../../${DEMO}/setup";`],
    ["require", `const a = require("../../${DEMO}/a");`],
    ["dynamic import", `const a = await import("../../${DEMO}/a");`],
    ["import into infra", `import x from "../../infra/core/outputs.json";`],
    ["import into infra/demo", `import x from "../../infra/demo/outputs.json";`],
  ])("flags a %s and names the file", (_label, source) => {
    const bad = file("ingest/index.ts");
    const result = findViolations(new Map([[bad, source]]), repoRoot);
    expect(result.length).toBeGreaterThan(0);
    expect(new Set(result.map((v) => v.file))).toEqual(new Set([bad]));
    expect(result.some((v) => v.kind === "forbidden-import")).toBe(true);
  });

  it("flags imports in .mjs files", () => {
    const bad = file("esbuild.config.mjs");
    const result = findViolations(new Map([[bad, `import x from "../infra/x.mjs";`]]), repoRoot);
    expect(result).toEqual([{ file: bad, kind: "forbidden-import", detail: "../infra/x.mjs" }]);
  });

  it("resolves the specifier against the importing file's folder", () => {
    // services/a/b/c.ts -> ../../../infra/y is <repo>/infra/y
    const bad = file("a/b/c.ts");
    const result = findViolations(new Map([[bad, `import y from "../../../infra/y";`]]), repoRoot);
    expect(result).toHaveLength(1);
  });

  it("allows imports of contracts, siblings and packages", () => {
    const text = [
      `import type { IncidentEventV0 } from "../../contracts/incident-event/v0/types";`,
      `import schema from "../../contracts/incident-event/v0/schema.json";`,
      `import { a } from "./a";`,
      `import { b } from "../shared/b";`,
      `import { vi } from "vitest";`,
      `import { c } from "node:path";`,
    ].join("\n");
    const ok = file("cloudwatch-adapter/index.ts");
    expect(findViolations(new Map([[ok, text]]), repoRoot)).toEqual([]);
  });

  it("does not treat a similarly named sibling folder as the infra folder", () => {
    const ok = file("a/index.ts");
    const text = `import x from "../../infrastructure/x";`;
    expect(findViolations(new Map([[ok, text]]), repoRoot)).toEqual([]);
  });

  it("reports only the offending file in a mixed map", () => {
    const good = file("shared/ok.ts");
    const bad = file("shared/bad.ts");
    const result = findViolations(
      new Map([
        [good, "export const a = 1;"],
        [bad, `// see ${DEMO}`],
      ]),
      repoRoot,
    );
    expect(result.map((v) => v.file)).toEqual([bad]);
  });
});
