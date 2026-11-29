/**
 * Golden tests (control-room-drill 12.3, 12.4, 12.5): every file of `demo-harness/tests/golden/`
 * goes through the live DrillSource with a fake fetch. The folder is read at run time with fs and
 * nothing is imported from `demo-harness/`; the suite is skipped when the folder is absent.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createLiveDrillSource } from "../../src/data/live/drill-source";

const GOLDEN_DIR = resolve(__dirname, "../../../demo-harness/tests/golden");
const present = existsSync(GOLDEN_DIR);
const files = present ? readdirSync(GOLDEN_DIR).filter((f) => f.endsWith(".json")).sort() : [];

const ERROR_KINDS: Record<string, string> = {
  "error-alarm-active.json": "alarm_active",
  "error-busy.json": "busy",
  "error-daily-limit.json": "daily_limit",
  "error-internal.json": "server",
  "error-not-found.json": "not_found",
  "error-unknown-scenario.json": "unknown_scenario",
};

function sourceReplying(status: number, text: string) {
  const fetchFn = (async () => new Response(text, { status })) as typeof fetch;
  return createLiveDrillSource({
    drillApiUrl: "https://drill.example.test",
    session: { getAccessToken: () => "token" },
    fetchFn,
  });
}

describe.skipIf(!present)("drill golden files through the live DrillSource", () => {
  it("finds golden files", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    const text = present ? readFileSync(join(GOLDEN_DIR, file), "utf8") : "";

    it(`${file} is accepted by its route`, async () => {
      if (file.startsWith("error-")) {
        const expected = ERROR_KINDS[file] ?? "server";
        const result = await sourceReplying(file === "error-internal.json" ? 500 : 409, text).start("the-regex");
        expect(result).toEqual({ ok: false, error: { kind: expected } });
      } else if (file === "scenarios-list.json") {
        const result = await sourceReplying(200, text).listScenarios();
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.value.length).toBeGreaterThan(0);
      } else if (file === "runs-list.json") {
        const result = await sourceReplying(200, text).listRuns({ limit: 2 });
        expect(result.ok).toBe(true);
        if (result.ok) expect(result.value.length).toBe(JSON.parse(text).runs.length);
      } else if (file.startsWith("run-")) {
        const wire = JSON.parse(text) as Record<string, unknown>;
        for (const call of ["start", "end"] as const) {
          const source = sourceReplying(200, text);
          const result = await (call === "start" ? source.start("the-regex") : source.end("run-1"));
          expect(result.ok).toBe(true);
          if (!result.ok) continue;
          expect(result.value.runId).toBe(wire["runId"]);
          expect(result.value.phase).toBe(wire["phase"]);
          expect(result.value.endRequested !== undefined).toBe(typeof wire["endRequested"] === "string");
          expect(result.value.endReason !== undefined).toBe(typeof wire["endReason"] === "string");
        }
      } else {
        throw new Error(`No golden test route for ${file}`);
      }
    });
  }
});
