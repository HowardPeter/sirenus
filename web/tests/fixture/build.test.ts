// @vitest-environment node
/** P10: the production bundle holds no fixture marker and has one HTML input (12.5). */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";
import { describe, expect, it } from "vitest";
import { htmlInputs } from "../../vite.config";

const root = resolve(__dirname, "..", "..");
const MARKER = "sirenus-fixture-marker";
const beaconInput = existsSync(join(root, "virtual", "beacon", "index.html")) ? ["virtual/beacon/index"] : [];
const phoneInput = existsSync(join(root, "virtual", "phone", "index.html")) ? ["virtual/phone/index"] : [];
const virtualInputs = [...beaconInput, ...phoneInput];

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
  it("has no fixture input outside mode fixture", () => {
    // The beacon page is an input only when web/virtual/beacon/index.html exists (virtual-light 10.3, 10.6).
    expect(Object.keys(htmlInputs("production")).sort()).toEqual(["index", ...virtualInputs].sort());
    expect(Object.keys(htmlInputs("fixture")).sort()).toEqual(["fixture", "index", ...virtualInputs].sort());
  });

  it("emits only the app and beacon pages and no fixture marker", async () => {
    const out = await buildTo("production");
    try {
      expect(out.all.filter((f) => f.endsWith(".html")).map((f) => f.slice(out.dir.length + 1)).sort()).toEqual(["index.html", ...virtualInputs.map((p) => `${p}.html`)].sort());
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
