// Core import guard and type-stripping smoke test (design "Testing Strategy"; Requirements 2.1, 10.1).
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const pkgRoot = fileURLToPath(new URL("..", import.meta.url));
const coreDir = fileURLToPath(new URL("../src/core/", import.meta.url));

// Block the AWS SDK, the MQTT library and the I/O shell: importing any of them throws.
vi.mock("@aws-sdk/client-ssm", () => {
  throw new Error("core must not import the AWS SDK");
});
vi.mock("mqtt", () => {
  throw new Error("core must not import the MQTT library");
});
vi.mock("../src/io/mqtt.ts", () => {
  throw new Error("core must not import src/io");
});
vi.mock("../src/io/ssm.ts", () => {
  throw new Error("core must not import src/io");
});
vi.mock("../src/io/sinks.ts", () => {
  throw new Error("core must not import src/io");
});

const coreFiles = readdirSync(coreDir).filter((f) => f.endsWith(".ts"));

describe("core import guard", () => {
  it("finds core files", () => {
    expect(coreFiles.length).toBeGreaterThan(0);
  });

  it.each(coreFiles)("src/core/%s imports with the SDK and MQTT blocked", async (file) => {
    await expect(import(/* @vite-ignore */ `../src/core/${file}`)).resolves.toBeDefined();
  });

  it.each(coreFiles)("src/core/%s has no import of io, the SDK or mqtt", (file) => {
    const src = readFileSync(coreDir + file, "utf8");
    const specs = [...src.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]);
    for (const spec of specs) {
      expect(spec).not.toMatch(/(^|\/)io\//);
      expect(spec).not.toMatch(/^@aws-sdk\//);
      expect(spec).not.toMatch(/^mqtt(\/|$)/);
    }
  });
});

describe("type-stripping smoke test", () => {
  it("runs node src/main.ts with a bad mode: Setup_Error on stderr, exit 1, empty stdout", () => {
    const r = spawnSync(process.execPath, ["src/main.ts", "bogus-mode"], {
      cwd: pkgRoot,
      encoding: "utf8",
      timeout: 20000,
    });
    expect(r.status).toBe(1);
    expect(r.stdout).toBe("");
    expect(r.stderr).toContain("bogus-mode");
    expect(r.stderr.trim().split("\n")).toHaveLength(1);
  });
});
