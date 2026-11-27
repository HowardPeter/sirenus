// @vitest-environment node
/** P10: the production bundle holds no fixture marker and has one HTML input (12.5). */
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { htmlInputs } from "../../vite.config";

const root = resolve(__dirname, "..", "..");
const MARKER = "sirenus-fixture-marker";

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

async function buildTo(mode: string): Promise<{ all: string[]; text: string; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), `sirenus-${mode}-`));
  await build({ root, mode, logLevel: "silent", build: { outDir: dir, emptyOutDir: true } });
  const all = files(dir);
  return { all, dir, text: all.map((f) => readFileSync(f, "utf8")).join("\n") };
}

describe("fixture mode is not in the production build (P10, 12.5)", () => {
  it("has one HTML input outside mode fixture", () => {
    expect(Object.keys(htmlInputs("production"))).toEqual(["index"]);
    expect(Object.keys(htmlInputs("fixture")).sort()).toEqual(["fixture", "index"]);
  });

  it("emits one HTML page and no fixture marker", async () => {
    const out = await buildTo("production");
    try {
      expect(out.all.filter((f) => f.endsWith(".html")).map((f) => f.slice(out.dir.length + 1))).toEqual(["index.html"]);
      expect(out.text).not.toContain(MARKER);
      expect(out.text).not.toContain("fixture.invalid");
    } finally {
      rmSync(out.dir, { recursive: true, force: true });
    }
  }, 120_000);

  it("the fixture build does contain the marker (the check can fail)", async () => {
    const out = await buildTo("fixture");
    try {
      expect(out.all.some((f) => f.endsWith("fixture.html"))).toBe(true);
      expect(out.text).toContain(MARKER);
    } finally {
      rmSync(out.dir, { recursive: true, force: true });
    }
  }, 120_000);
});
