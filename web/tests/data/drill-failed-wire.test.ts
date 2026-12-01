/**
 * Wire fixture for a `done` Run with `failure` (control-room-drill 18.4, 12.3, 12.4).
 * The hand-written reply always runs; the golden `done/failed` file runs when
 * `demo-harness/tests/golden/` has it. Nothing is imported from `demo-harness/`.
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createLiveDrillSource } from "../../src/data/live/drill-source";

const GOLDEN_FILE = join(resolve(__dirname, "../../../demo-harness/tests/golden"), "run-done-failed.json");

const HAND_WRITTEN = {
  runId: "run-1",
  scenarioId: "the-regex",
  phase: "done",
  endReason: "failed",
  failure: "fault_start_denied",
  phaseStartedAt: { warming: "2026-11-20T10:00:00.000Z", done: "2026-11-20T10:00:03.000Z" },
  endRequested: null,
  latestFaultEnd: "2026-11-20T10:03:03.000Z",
  pageAlarmArn: "arn:aws:cloudwatch:us-east-1:000000000000:alarm:fake-page-alarm",
};

function sourceReplying(text: string) {
  const fetchFn = (async () => new Response(text, { status: 200 })) as typeof fetch;
  return createLiveDrillSource({
    drillApiUrl: "https://drill.example.test",
    session: { getAccessToken: () => "token" },
    fetchFn,
  });
}

async function readRun(text: string) {
  const source = sourceReplying(text);
  const started = await source.start("the-regex");
  const ended = await source.end("run-1");
  return [started, ended] as const;
}

describe("done Run with failure on the wire", () => {
  it("hand-written reply is accepted with its failure code", async () => {
    for (const result of await readRun(JSON.stringify(HAND_WRITTEN))) {
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.value.phase).toBe("done");
      expect(result.value.endReason).toBe("failed");
      expect(result.value.failure).toBe("fault_start_denied");
    }
  });

  it("an unknown failure value is dropped without an error", async () => {
    const [result] = await readRun(JSON.stringify({ ...HAND_WRITTEN, failure: "something_new" }));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.failure).toBeUndefined();
  });

  it.skipIf(!existsSync(GOLDEN_FILE))("golden done/failed file is accepted with its failure code", async () => {
    const text = readFileSync(GOLDEN_FILE, "utf8");
    const wire = JSON.parse(text) as Record<string, unknown>;
    expect(wire["failure"]).toBeDefined();
    for (const result of await readRun(text)) {
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      expect(result.value.phase).toBe("done");
      expect(result.value.failure).toBe(wire["failure"]);
    }
  });
});
