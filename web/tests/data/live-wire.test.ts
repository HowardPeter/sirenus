/**
 * Bug condition exploration (control-room-wire-fix, Properties 1 and 2).
 * Golden wire replies written by the handler tests are served through a fake fetch into the real
 * live source. These tests FAIL on unfixed code; that confirms the defects 1.1 to 1.6.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLiveSource } from "../../src/data/live/live-source";

const goldenDir = join(__dirname, "..", "..", "..", "services", "tests", "golden");
const golden = (name: string): string => readFileSync(join(goldenDir, name), "utf8");

function sourceServing(body: string, status = 200) {
  const fetchFn = (async () => ({ status, text: async () => body })) as unknown as typeof fetch;
  return createLiveSource({
    config: { apiUrl: "https://api.test", wsUrl: "wss://ws.test" },
    session: { getAccessToken: () => "token" },
    fetchFn,
    createSocket: () => ({ start() {}, stop() {} }) as never,
  });
}

describe("review golden maps to Review (2.1, 2.2, 2.3)", () => {
  it("returns items with seconds and absent nulls", async () => {
    const result = await sourceServing(golden("web-read-review.json")).getReview();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const review = result.value;
    expect(review.items).toHaveLength(2);
    expect(review.items[0]).toMatchObject({ incidentId: "inc-closed-1", mttaSeconds: 90, mttrSeconds: 600, escalations: 1, channel: "phone", tier: 2 });
    expect(review.items[0]?.level).toBe(2);
    expect(review.items[1]?.level).toBe(3);
    expect(review.items[1]?.mttaSeconds).toBeUndefined();
    expect(review.items[1]?.mttrSeconds).toBe(300);
    expect(review.averageMttaSeconds).toBe(90);
    expect(review.averageMttrSeconds).toBe(450);
  });

  it("maps the empty review to no items and no averages", async () => {
    const result = await sourceServing(golden("web-read-review-empty.json")).getReview();
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.items).toEqual([]);
    expect(result.value.averageMttaSeconds).toBeUndefined();
    expect(result.value.averageMttrSeconds).toBeUndefined();
  });
});

describe("context golden maps to ContextReply (2.4, 2.5, 2.6)", () => {
  it("keeps group and turns the Logs Insights time into ISO UTC under TZ=Asia/Ho_Chi_Minh (P11)", async () => {
    const previous = process.env["TZ"];
    process.env["TZ"] = "Asia/Ho_Chi_Minh";
    try {
      const result = await sourceServing(golden("web-context-ok.json")).getContext("inc-1");
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.logs?.lines[0]).toEqual({
        at: "2026-11-20T10:02:00.000Z",
        message: "ERROR checkout failed",
        group: "/aws/lambda/shop-checkout",
      });
      expect(result.value.logs?.lines[1]?.group).toBe("/aws/lambda/shop-payments");
    } finally {
      if (previous === undefined) delete process.env["TZ"];
      else process.env["TZ"] = previous;
    }
  });

  it("copies time to at, converts fetchedAt and window", async () => {
    const result = await sourceServing(golden("web-context-ok.json")).getContext("inc-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const ctx = result.value;
    expect(ctx.fetchedAt).toBe(new Date(1795169100000).toISOString());
    expect(ctx.window).toEqual({ from: "2026-11-20T09:45:00.000Z", to: "2026-11-20T10:05:00.000Z" });
    expect(ctx.logs?.lines[0]?.at).toBe("2026-11-20T10:02:00.000Z");
    expect(ctx.cloudtrail?.events[0]?.at).toBe("2026-11-20T10:03:00.000Z");
    expect(ctx.cloudtrail?.events[1]?.at).toBe("");
  });

  it("leaves logs absent when the wire has none", async () => {
    const result = await sourceServing(golden("web-context-no-logs.json")).getContext("inc-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.logs).toBeUndefined();
  });

  it("maps the other-account reply with skipped", async () => {
    const result = await sourceServing(golden("web-context-other-account.json")).getContext("inc-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.skipped).toBe("other_account");
  });

  it("maps the throttled reply", async () => {
    const result = await sourceServing(golden("web-context-throttled.json")).getContext("inc-1");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.cloudtrail?.status).toBe("throttled");
    expect(typeof result.value.fetchedAt).toBe("string");
  });
});

describe("wrong shapes are server errors (2.7)", () => {
  it("returns server for { incidents: 'x' } on the review route", async () => {
    const result = await sourceServing(JSON.stringify({ incidents: "x" })).getReview();
    expect(result).toEqual({ ok: false, error: { kind: "server" } });
  });

  it("returns server for a context body with wrong types", async () => {
    const result = await sourceServing(JSON.stringify({ incidentId: 1, logs: "x" })).getContext("inc-1");
    expect(result).toEqual({ ok: false, error: { kind: "server" } });
  });
});
