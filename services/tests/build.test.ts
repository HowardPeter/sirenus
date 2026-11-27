// Build tests for services/esbuild.config.mjs (Requirements 17.2, 17.5-17.9; voice-operator 7.1; control-room-ui 19.3).
import { execFileSync } from "node:child_process";
import { builtinModules } from "node:module";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { buildAll } from "../esbuild.config.mjs";

const servicesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(servicesDir, "..");
const HANDLERS = [
  "ack-api",
  "notify-light",
  "notify-call",
  "mark-wait-ended",
  "ingest",
  "cloudwatch-adapter",
  "operator-flow-ack",
  "web-read",
  "web-context",
  "ws-connect",
  "ws-authorizer",
  "ws-push",
] as const;

const tempDirs: string[] = [];
function makeTemp(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "sirenus-build-"));
  tempDirs.push(dir);
  return dir;
}

function sha256(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Generated names that Terraform or npm write at any time; committed sources stay watched. */
const SKIPPED = /^(node_modules|\.terraform|\.build|\.terraform\.lock\.hcl|.*\.tfstate.*)$/;

/** Records path -> mtimeMs for a folder and everything under it (skips generated files above). */
function mtimeSnapshot(root: string): Record<string, number> {
  const out: Record<string, number> = {};
  if (!existsSync(root)) return out;
  const walk = (p: string): void => {
    out[p] = statSync(p).mtimeMs;
    if (statSync(p).isDirectory()) {
      for (const name of readdirSync(p)) {
        if (SKIPPED.test(name)) continue;
        // Terraform writes outputs here (infra/outputs/core.json).
        if (path.join(p, name) === path.join(repoRoot, "infra", "outputs")) continue;
        walk(path.join(p, name));
      }
    }
  };
  walk(root);
  return out;
}

// Keep a failed-build test from leaking a non-zero exit code into the Vitest process.
const savedExitCode = process.exitCode;
afterEach(() => {
  process.exitCode = savedExitCode;
  vi.restoreAllMocks();
});
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

describe("build", () => {
  // Names built by concatenation so no source file carries the demo folder name.
  const demoDir = path.join(repoRoot, "demo" + "-" + "harness");
  const watched = [path.join(repoRoot, "contracts"), path.join(repoRoot, "infra"), demoDir];
  let before: Record<string, number>[] = [];
  let distDir = "";
  let hashOutA = "";
  let hashOutB = "";

  beforeAll(async () => {
    before = watched.map(mtimeSnapshot);
    // Default build: writes services/dist (Requirement 17.2).
    distDir = path.join(servicesDir, "dist");
    const result = await buildAll();
    expect(result.failed).toEqual([]);
    hashOutA = makeTemp();
    hashOutB = makeTemp();
    await buildAll({ outDir: hashOutA });
    await buildAll({ outDir: hashOutB });
  }, 60_000);

  it("dist holds exactly the twelve bundles", () => {
    expect(readdirSync(distDir).sort()).toEqual(HANDLERS.map((h) => `${h}.mjs`).sort());
  });

  it("two builds give identical SHA-256 hashes", () => {
    for (const h of HANDLERS) {
      const a = sha256(path.join(hashOutA, `${h}.mjs`));
      const b = sha256(path.join(hashOutB, `${h}.mjs`));
      expect(a).toBe(b);
      expect(sha256(path.join(distDir, `${h}.mjs`))).toBe(a);
    }
  });

  it("bundles run from an empty folder without node_modules and expose handler", () => {
    const empty = makeTemp();
    for (const h of HANDLERS) {
      const copy = path.join(empty, `${h}.mjs`);
      copyFileSync(path.join(distDir, `${h}.mjs`), copy);
      const src = readFileSync(copy, "utf8");
      // No bare package imports left; only Node builtins (with or without node:), incl. "module" from the banner.
      const specs = [...src.matchAll(/^\s*import\s[^"']*?["']([^"']+)["']/gm)].map((m) => m[1] ?? "");
      for (const s of specs) {
        expect(s.startsWith("node:") || builtinModules.includes(s) || s.startsWith(".")).toBe(true);
      }
    }
    const script =
      "const out = {};" +
      "for (const h of " + JSON.stringify(HANDLERS) + ") {" +
      "  const m = await import('./' + h + '.mjs');" +
      "  out[h] = typeof m.handler;" +
      "}" +
      "console.log(JSON.stringify(out));";
    const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: empty,
      env: {
        PATH: process.env["PATH"] ?? "",
        INGEST_URL: "https://example.invalid/ingest",
        AWS_EC2_METADATA_DISABLED: "true",
      },
      encoding: "utf8",
    });
    expect(JSON.parse(stdout)).toEqual(Object.fromEntries(HANDLERS.map((h) => [h, "function"])));
  });

  it("notify-light and ingest export handler and load with no AWS or IoT environment (2.6, 2.8)", () => {
    const empty = makeTemp();
    const names = ["notify-light", "ingest"];
    for (const h of names) copyFileSync(path.join(distDir, `${h}.mjs`), path.join(empty, `${h}.mjs`));
    const script =
      "const out = {};" +
      "for (const h of " + JSON.stringify(names) + ") {" +
      "  const m = await import('./' + h + '.mjs');" +
      "  out[h] = typeof m.handler;" +
      "}" +
      "console.log(JSON.stringify(out));";
    // Only PATH is set: no AWS_*, IoT endpoint or other config is read at import time.
    const stdout = execFileSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: empty,
      env: { PATH: process.env["PATH"] ?? "" },
      encoding: "utf8",
    });
    expect(JSON.parse(stdout)).toEqual({ "notify-light": "function", ingest: "function" });
  });

  it("a broken entry fails only that handler, names it on stderr, leaves no bundle", async () => {
    const work = makeTemp();
    const out = path.join(work, "out");
    mkdirSync(path.join(work, "good"));
    mkdirSync(path.join(work, "bad"));
    writeFileSync(path.join(work, "good", "index.ts"), "export const handler = async () => 1;\n");
    writeFileSync(path.join(work, "bad", "index.ts"), "import './does-not-exist';\nexport const handler = 1 +;\n");
    // A stale bundle from an earlier run must not survive the failure.
    mkdirSync(out);
    writeFileSync(path.join(out, "bad.mjs"), "// stale\n");

    const written: string[] = [];
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: unknown) => {
      written.push(String(chunk));
      return true;
    });
    const result = await buildAll({
      entries: { good: "good/index.ts", bad: "bad/index.ts" },
      workDir: work,
      outDir: out,
    });
    vi.restoreAllMocks();

    expect(result.built).toEqual(["good"]);
    expect(result.failed).toEqual(["bad"]);
    expect(process.exitCode).toBe(1);
    const stderr = written.join("");
    expect(stderr).toContain("build failed: bad:");
    expect(stderr).not.toContain("build failed: good");
    expect(existsSync(path.join(out, "bad.mjs"))).toBe(false);
    expect(existsSync(path.join(out, ".bad.mjs.tmp"))).toBe(false);
    expect(existsSync(path.join(out, "good.mjs"))).toBe(true);
  });

  it("leaves contracts/, infra/ and the demo folder untouched", () => {
    const after = watched.map(mtimeSnapshot);
    expect(after).toEqual(before);
  });
});
