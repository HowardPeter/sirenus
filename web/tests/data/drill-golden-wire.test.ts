/** Cross-check: the web wire decoder reads the drill engine's golden replies (brief m8-drill-fix-2, 3.5). */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decodeRun, decodeRuns, decodeScenarios } from "../../src/data/live/drill-wire";

const dir = join(import.meta.dirname, "../../../demo-harness/tests/golden");
const golden = (name: string): unknown => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));

describe("demo-harness goldens", () => {
  it("run-done-ended-settling decodes with settling true", () => {
    const r = decodeRun(golden("run-done-ended-settling"));
    expect(r.ok && r.value).toMatchObject({ phase: "done", endReason: "ended", settling: true });
  });

  it("run-done-ended decodes with settling false", () => {
    const r = decodeRun(golden("run-done-ended"));
    expect(r.ok && r.value.settling).toBe(false);
  });

  it("every run golden decodes and carries a boolean settling", () => {
    for (const name of [
      "run-warming",
      "run-injecting",
      "run-recovering-end-requested",
      "run-done-ended",
      "run-done-max-duration",
      "run-done-failed",
    ]) {
      const r = decodeRun(golden(name));
      expect(r.ok, name).toBe(true);
      if (r.ok) expect(typeof r.value.settling).toBe("boolean");
    }
  });

  it("runs-list decodes", () => {
    const r = decodeRuns(golden("runs-list"));
    expect(r.ok && r.value.length).toBeGreaterThan(0);
  });

  it("scenarios-list decodes to two scenarios", () => {
    const r = decodeScenarios(golden("scenarios-list"));
    expect(r.ok && r.value.map((s) => s.id)).toEqual(["the-regex", "the-slow-morning"]);
  });

  it("a reply without settling reads as false", () => {
    const { settling: _drop, ...rest } = golden("run-done-ended") as Record<string, unknown>;
    const r = decodeRun(rest);
    expect(r.ok && r.value.settling).toBe(false);
  });
});
