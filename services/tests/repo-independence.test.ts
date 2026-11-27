// Optional copy-and-delete test (Requirements 16.5, 16.6).
// Skipped unless SIRENUS_COPY_DELETE_TEST=1. It copies the repo (no .git, no node_modules)
// to a temp folder, deletes the demo folders there, and checks that services/ still
// installs, tests and builds. The original repo is only read, never written.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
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

// voice-operator 7.1, 7.2, 7.4: the Flow_Lambda and the new shared modules never import
// demo code and never name a demo folder or demo alarm. Runs always (no copy needed).
const DEMO_INFRA = "infra" + "/demo";
const DEMO_ALARM_DENYLIST = ["sirenus" + "-page-", "demo" + "-checkout"];
const VOICE_OPERATOR_SCOPE = [
  "operator-flow-ack",
  "tests/operator-flow-ack",
  "shared/operator-script.ts",
  "shared/operator-voice.ts",
  "shared/call-budget.ts",
  "shared/signer.ts",
] as const;

function sourceFiles(target: string, out: string[] = []): string[] {
  if (!existsSync(target)) return out;
  if (statSync(target).isFile()) {
    out.push(target);
    return out;
  }
  for (const entry of readdirSync(target, { withFileTypes: true })) {
    const full = path.join(target, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|mts|mjs|js|json)$/.test(entry.name)) out.push(full);
  }
  return out;
}

describe("voice-operator independence scan (Requirements 7.1, 7.2, 7.4)", () => {
  it("scopes exist for the Flow_Lambda and the shared modules", () => {
    for (const rel of ["operator-flow-ack", "shared/operator-script.ts", "shared/operator-voice.ts", "shared/call-budget.ts", "shared/signer.ts"]) {
      expect(existsSync(path.join(servicesDir, rel)), `${rel} exists`).toBe(true);
    }
  });

  it("names no demo folder, demo infra path or demo alarm in the scoped files", () => {
    const banned = [DEMO_FOLDER, DEMO_INFRA, ...DEMO_ALARM_DENYLIST];
    const files = VOICE_OPERATOR_SCOPE.flatMap((rel) => sourceFiles(path.join(servicesDir, rel)));
    expect(files.length).toBeGreaterThan(0);
    const hits = files
      .filter((f) => f !== fileURLToPath(import.meta.url))
      .flatMap((f) => {
        const text = readFileSync(f, "utf8");
        return banned.filter((name) => text.includes(name)).map((name) => `${path.relative(servicesDir, f)}: ${name}`);
      });
    expect(hits).toEqual([]);
  });
});

// control-room-ui 19.3: the new handlers never import or name demo code.
const CONTROL_ROOM_SCOPE = ["web-read", "web-context", "ws-authorizer", "ws-connect", "ws-push", "tests/web-read", "tests/web-context", "tests/ws-authorizer", "tests/ws-connect", "tests/ws-push"] as const;

describe("control-room-ui independence scan (Requirement 19.3)", () => {
  it("names no demo folder, demo infra path or demo alarm in the new handlers", () => {
    for (const rel of ["web-read", "web-context", "ws-authorizer", "ws-connect", "ws-push"]) {
      expect(existsSync(path.join(servicesDir, rel)), `${rel} exists`).toBe(true);
    }
    const banned = [DEMO_FOLDER, DEMO_INFRA, ...DEMO_ALARM_DENYLIST];
    const files = CONTROL_ROOM_SCOPE.flatMap((rel) => sourceFiles(path.join(servicesDir, rel)));
    expect(files.length).toBeGreaterThan(0);
    const hits = files.flatMap((f) => {
      const text = readFileSync(f, "utf8");
      return banned.filter((name) => text.includes(name)).map((name) => `${path.relative(servicesDir, f)}: ${name}`);
    });
    expect(hits).toEqual([]);
  });
});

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
          "operator-flow-ack.mjs",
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
