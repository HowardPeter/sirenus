import { PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { describe, expect, it } from "vitest";
import { enterPhase, newRunRecord, withEndReason, type RunRecord } from "../../src/drill/run.js";
import {
  DAY_TTL_SECONDS,
  LOCK_TTL_SECONDS,
  acquireLock,
  getLiveLock,
  getRun,
  incrementDay,
  listRuns,
  putRun,
  releaseLock,
  requestEnd,
  saveRun,
  type StoreCtx,
} from "../../src/drill/store.js";
import { createFakeTable, key } from "./fake-table.js";

const T0 = new Date("2026-11-20T10:00:00Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const epoch = (d: Date) => Math.floor(d.getTime() / 1000);

function setup() {
  const table = createFakeTable();
  const ctx: StoreCtx = { client: table, table: "drill" };
  return { table, ctx };
}
const run = (id: string, now = T0): RunRecord =>
  newRunRecord({ runId: id, scenarioId: "the-regex", channel: "web", pageAlarmArn: "arn:alarm", maxDurationSeconds: 600, now });

describe("lock", () => {
  it("expires after 15 minutes (design: Lock expiry)", () => {
    expect(LOCK_TTL_SECONDS).toBe(15 * 60);
  });

  it("is taken once; a live lock refuses the second start (2.6)", async () => {
    const { ctx } = setup();
    expect(await acquireLock(ctx, "r1", T0)).toBe(true);
    expect(await acquireLock(ctx, "r2", at(60))).toBe(false);
    expect((await getLiveLock(ctx, at(60)))?.runId).toBe("r1");
  });

  it("expires after 15 minutes and is then taken over (2.8)", async () => {
    const { ctx, table } = setup();
    await acquireLock(ctx, "r1", T0);
    expect(table.items.get(key("LOCK", "ACTIVE"))!.expiresAt).toBe(epoch(T0) + LOCK_TTL_SECONDS);
    expect(await getLiveLock(ctx, at(LOCK_TTL_SECONDS + 1))).toBeNull();
    expect(await acquireLock(ctx, "r2", at(LOCK_TTL_SECONDS + 1))).toBe(true);
    expect((await getLiveLock(ctx, at(LOCK_TTL_SECONDS + 2)))?.runId).toBe("r2");
  });

  it("is released only by its holder", async () => {
    const { ctx } = setup();
    await acquireLock(ctx, "r1", T0);
    expect(await releaseLock(ctx, "r2")).toBe(false);
    expect(await releaseLock(ctx, "r1")).toBe(true);
    expect(await getLiveLock(ctx, T0)).toBeNull();
    expect(await releaseLock(ctx, "r1")).toBe(false);
  });
});

describe("day counter", () => {
  it("counts up to the limit then refuses, and expires after 2 days (2.4)", async () => {
    const { ctx, table } = setup();
    expect(await incrementDay(ctx, T0, 2)).toBe(true);
    expect(await incrementDay(ctx, T0, 2)).toBe(true);
    expect(await incrementDay(ctx, T0, 2)).toBe(false);
    const item = table.items.get(key("DAY#2026-11-20", "COUNT"))!;
    expect(item.count).toBe(2);
    expect(item.expiresAt).toBe(epoch(T0) + DAY_TTL_SECONDS);
  });

  it("uses a separate counter per UTC day and refuses a non-positive limit", async () => {
    const { ctx } = setup();
    expect(await incrementDay(ctx, T0, 1)).toBe(true);
    expect(await incrementDay(ctx, at(86400), 1)).toBe(true);
    expect(await incrementDay(ctx, T0, 0)).toBe(false);
  });
});

describe("run read and write", () => {
  it("puts a run once and reads it back", async () => {
    const { ctx } = setup();
    expect(await putRun(ctx, run("r1"))).toBe(true);
    expect(await putRun(ctx, run("r1"))).toBe(false);
    expect((await getRun(ctx, "r1"))?.phase).toBe("warming");
    expect(await getRun(ctx, "nope")).toBeNull();
  });

  it("saveRun writes worker fields with UpdateItem only, never PutItem (7.x)", async () => {
    const { ctx, table } = setup();
    const r = run("r1");
    await putRun(ctx, r);
    table.sent.length = 0;
    const next = { ...enterPhase(r, "injecting", at(120)), faultStartedAt: at(120).toISOString(), experimentId: "exp1" };
    expect(await saveRun(ctx, r, next)).toBe(true);
    const stored = (await getRun(ctx, "r1"))!;
    expect(stored).toMatchObject({ phase: "injecting", experimentId: "exp1", faultStartedAt: at(120).toISOString() });
    expect(stored.phaseStartedAt.injecting).toBe(at(120).toISOString());
    expect(table.sent.some((c) => c instanceof PutCommand)).toBe(false);
    expect(table.sent.some((c) => c instanceof UpdateCommand)).toBe(true);
  });

  it("a stale phase returns false, not an error, and writes nothing (5.6)", async () => {
    const { ctx } = setup();
    const r = run("r1");
    await putRun(ctx, r);
    await saveRun(ctx, r, enterPhase(r, "injecting", at(120)));
    expect(await saveRun(ctx, r, enterPhase(r, "recovering", at(130)))).toBe(false);
    expect((await getRun(ctx, "r1"))?.phase).toBe("injecting");
  });

  it("End fault landing between a tick's read and write is kept (P15)", async () => {
    const { ctx, table } = setup();
    await putRun(ctx, enterPhase(run("r1"), "injecting", at(120)));
    const read = (await getRun(ctx, "r1"))!;
    table.beforeNextUpdate = () => {
      table.items.get(key("RUN", "r1"))!.endRequestedAt = at(130).toISOString();
    };
    expect(await saveRun(ctx, read, { ...read, faultStartedAt: at(120).toISOString() })).toBe(true);
    const stored = (await getRun(ctx, "r1"))!;
    expect(stored.endRequestedAt).toBe(at(130).toISOString());
    expect(stored.faultStartedAt).toBe(at(120).toISOString());
  });

  it("a stale copy without endRequestedAt does not erase it", async () => {
    const { ctx } = setup();
    const r = run("r1");
    await putRun(ctx, r);
    await requestEnd(ctx, "r1", at(5));
    await saveRun(ctx, r, { ...r, faultStartedAt: at(6).toISOString() });
    expect((await getRun(ctx, "r1"))?.endRequestedAt).toBe(at(5).toISOString());
  });

  it("endReason is write-once (6.6)", async () => {
    const { ctx } = setup();
    const r = run("r1");
    await putRun(ctx, r);
    await saveRun(ctx, r, withEndReason(r, "ended"));
    await saveRun(ctx, r, withEndReason(r, "failed"));
    expect((await getRun(ctx, "r1"))?.endReason).toBe("ended");
  });

  it("entering done stores endedAt and a 90 day TTL (7.6)", async () => {
    const { ctx } = setup();
    const r = run("r1");
    await putRun(ctx, r);
    await saveRun(ctx, r, enterPhase(r, "done", at(900)));
    const stored = (await getRun(ctx, "r1"))!;
    expect(stored.endedAt).toBe(at(900).toISOString());
    expect(stored.expiresAt).toBe(epoch(at(900)) + 90 * 86400);
  });
});

describe("requestEnd", () => {
  it("is accepted in warming, once", async () => {
    const { ctx } = setup();
    await putRun(ctx, run("r1"));
    expect(await requestEnd(ctx, "r1", at(10))).toMatchObject({ outcome: "accepted" });
    expect(await requestEnd(ctx, "r1", at(20))).toMatchObject({ outcome: "unchanged" });
    expect((await getRun(ctx, "r1"))?.endRequestedAt).toBe(at(10).toISOString());
  });

  it("is accepted in injecting", async () => {
    const { ctx } = setup();
    await putRun(ctx, enterPhase(run("r1"), "injecting", at(120)));
    expect(await requestEnd(ctx, "r1", at(130))).toMatchObject({ outcome: "accepted" });
  });

  it.each(["recovering", "done"] as const)("changes nothing in %s (5.3)", async (phase) => {
    const { ctx } = setup();
    await putRun(ctx, enterPhase(run("r1"), phase, at(5)));
    expect(await requestEnd(ctx, "r1", at(10))).toMatchObject({ outcome: "unchanged" });
    expect((await getRun(ctx, "r1"))?.endRequestedAt).toBeUndefined();
  });

  it("returns not_found for an unknown run (5.4)", async () => {
    const { ctx } = setup();
    expect(await requestEnd(ctx, "nope", T0)).toEqual({ outcome: "not_found" });
  });
});

describe("listRuns", () => {
  async function seed(ctx: StoreCtx, n: number) {
    for (let i = 1; i <= n; i++) await putRun(ctx, run(`r${String(i).padStart(3, "0")}`, at(i)));
  }

  it("newest first, default and max 20, a bad limit is never an error (7.4)", async () => {
    const { ctx } = setup();
    await seed(ctx, 25);
    const def = await listRuns(ctx, T0);
    expect(def).toHaveLength(20);
    expect(def[0].sk).toBe("r025");
    expect(await listRuns(ctx, T0, 500)).toHaveLength(20);
    expect(await listRuns(ctx, T0, 3)).toHaveLength(3);
    expect(await listRuns(ctx, T0, 0)).toHaveLength(1);
    expect(await listRuns(ctx, T0, Number.NaN)).toHaveLength(20);
  });

  it("puts the active run first without a duplicate (7.5)", async () => {
    const { ctx } = setup();
    await seed(ctx, 5);
    await acquireLock(ctx, "r002", T0);
    expect((await listRuns(ctx, T0, 3)).map((r) => r.sk)).toEqual(["r002", "r005", "r004"]);
    expect(new Set((await listRuns(ctx, T0)).map((r) => r.sk)).size).toBe(5);
  });

  it("ignores an expired lock", async () => {
    const { ctx } = setup();
    await seed(ctx, 3);
    await acquireLock(ctx, "r001", T0);
    const list = await listRuns(ctx, at(LOCK_TTL_SECONDS + 5));
    expect(list.map((r) => r.sk)).toEqual(["r003", "r002", "r001"]);
  });
});
