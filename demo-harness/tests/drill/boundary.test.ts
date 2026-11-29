import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Plugin boundary: the drill is a removable prop and imports nothing from the core (10.1, 10.2, 10.4, 10.5).

const here = path.dirname(fileURLToPath(import.meta.url));
const harnessRoot = path.resolve(here, "../..");
const repoRoot = path.resolve(harnessRoot, "..");
const FORBIDDEN_DIRS = [path.join(repoRoot, "services"), path.join(repoRoot, "web")];

const SPECIFIER_PATTERNS = [
  /\b(?:import|export)\s[^'"`;]*?\sfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
];

function findSpecifiers(source: string): string[] {
  const found = new Set<string>();
  for (const re of SPECIFIER_PATTERNS) {
    for (const m of source.matchAll(re)) found.add(m[1]!);
  }
  return [...found];
}

function isInside(target: string, dir: string): boolean {
  const rel = path.relative(dir, target);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function isForbidden(specifier: string, fromFile: string): boolean {
  if (specifier.startsWith(".") || path.isAbsolute(specifier)) {
    const resolved = path.resolve(path.dirname(fromFile), specifier);
    return FORBIDDEN_DIRS.some((d) => isInside(resolved, d));
  }
  // Package aliases: "services/...", "web/...", "@services/...", "@sirenus/web", etc.
  return /^(@?[\w-]+\/)?(services|web)(\/|$)/.test(specifier) || /^@(services|web)(\/|$)/.test(specifier);
}

function scanSource(source: string, fromFile: string): string[] {
  return findSpecifiers(source).filter((s) => isForbidden(s, fromFile));
}

function listTs(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    return statSync(p).isDirectory() ? listTs(p) : p.endsWith(".ts") ? [p] : [];
  });
}

const drillFiles = [
  path.join(harnessRoot, "src/drill-api.ts"),
  path.join(harnessRoot, "src/drill-worker.ts"),
  ...listTs(path.join(harnessRoot, "src/drill")),
];

describe("drill plugin boundary (P13)", () => {
  it("scans the drill sources", () => {
    expect(drillFiles.length).toBeGreaterThanOrEqual(3);
  });

  it("imports nothing from services/ or web/", () => {
    const violations = drillFiles.flatMap((file) =>
      scanSource(readFileSync(file, "utf8"), file).map((s) => `${path.relative(harnessRoot, file)} -> ${s}`),
    );
    expect(violations).toEqual([]);
  });

  describe("scanner catches bad imports", () => {
    const file = path.join(harnessRoot, "src/drill/x.ts");
    it.each([
      `import { a } from "../../../services/shared/log.js";`,
      `import type { T } from "../../../web/src/types";`,
      `export * from "../../../services/engine/index.js";`,
      `const m = await import("../../../web/x.js");`,
      `const r = require("../../../services/x");`,
      `import "../../../services/side-effect.js";`,
      `import { a } from "services/shared/log";`,
      `import { a } from "@services/shared";`,
      `import {\n  a,\n  b,\n} from "../../../services/x.js";`,
    ])("flags %s", (src) => {
      expect(scanSource(src, file)).toHaveLength(1);
    });

    it("allows own sources, lib and packages", () => {
      const ok = [
        `import { a } from "./run.js";`,
        `import { json } from "../lib/http.js";`,
        `import { SFNClient } from "@aws-sdk/client-sfn";`,
        `import { x } from "../../scenarios/one.json";`,
      ].join("\n");
      expect(scanSource(ok, file)).toEqual([]);
    });
  });
});
