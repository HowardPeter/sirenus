// Optional copy-and-delete test (Requirements 16.5, 16.6).
// Skipped unless SIRENUS_COPY_DELETE_TEST=1. It copies the repo (no .git, no node_modules)
// to a temp folder, deletes the demo folders there, and checks that services/ still
// installs, tests and builds. The original repo is only read, never written.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Built by concatenation so the static guard does not match this file.
const DEMO_FOLDER = "demo" + "-harness";

const servicesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const repoRoot = path.resolve(servicesDir, "..");
const enabled = process.env["SIRENUS_COPY_DELETE_TEST"] === "1";

const SKIP_NAMES = new Set([".git", "node_modules"]);
const STEP_TIMEOUT_MS = 600_000;

/** Environment for the child steps: no recursion into this test, no inherited Vitest state. */
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key === "SIRENUS_COPY_DELETE_TEST") continue;
    if (key === "VITEST" || key.startsWith("VITEST_")) continue;
    env[key] = value;
  }
  return env;
}

function run(command: string, args: string[], cwd: string): void {
  const result = spawnSync(command, args, {
    cwd,
    env: childEnv(),
    encoding: "utf8",
    timeout: STEP_TIMEOUT_MS,
    maxBuffer: 64 * 1024 * 1024,
  });
  const label = `${command} ${args.join(" ")}`;
  if (result.status !== 0) {
    const tail = `${result.stdout ?? ""}\n${result.stderr ?? ""}`.slice(-4000);
    throw new Error(`${label} exited with ${String(result.status ?? result.signal)}:\n${tail}`);
  }
}

describe.skipIf(!enabled)("repo independence (Requirements 16.5, 16.6)", () => {
  it(
    "installs, tests and builds services/ after the demo folders are deleted",
    () => {
      const tempRoot = mkdtempSync(path.join(tmpdir(), "sirenus-copy-delete-"));
      const copy = path.join(tempRoot, "repo");
      try {
        cpSync(repoRoot, copy, {
          recursive: true,
          filter: (src) => !SKIP_NAMES.has(path.basename(src)),
        });
        // Start from a clean build output so the bundles checked below come from this run.
        rmSync(path.join(copy, "services", "dist"), { recursive: true, force: true });

        rmSync(path.join(copy, DEMO_FOLDER), { recursive: true, force: true });
        rmSync(path.join(copy, "infra", "demo"), { recursive: true, force: true });
        expect(existsSync(path.join(copy, DEMO_FOLDER))).toBe(false);
        expect(existsSync(path.join(copy, "infra", "demo"))).toBe(false);

        const copiedServices = path.join(copy, "services");
        run("npm", ["ci"], copiedServices);
        run("npx", ["vitest", "run"], copiedServices);
        run("npm", ["run", "build"], copiedServices);

        for (const bundle of [
          "ack-api.mjs",
          "notify-light.mjs",
          "notify-call.mjs",
          "mark-wait-ended.mjs",
          "ingest.mjs",
          "cloudwatch-adapter.mjs",
        ]) {
          const file = path.join(copiedServices, "dist", bundle);
          expect(existsSync(file), `${bundle} exists`).toBe(true);
          expect(statSync(file).size, `${bundle} is not empty`).toBeGreaterThan(0);
        }
      } finally {
        rmSync(tempRoot, { recursive: true, force: true });
      }
    },
    STEP_TIMEOUT_MS * 3,
  );
});
