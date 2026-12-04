import { describe, expect, it } from "vitest";
import type { AlarmState } from "../../src/drill/alarms.js";
import type { Fault, FaultOver, FaultScenario } from "../../src/drill/faults.js";
import { newRunRecord } from "../../src/drill/run.js";
import { acquireLock, getLiveLock, getRun, putRun, requestEnd, type StoreCtx } from "../../src/drill/store.js";
import { SETTLE_CAP_SECONDS, createWorker } from "../../src/drill-worker.js";
import { WARMUP_SECONDS } from "../../src/drill/run.js";
import { key, createFakeTable } from "./fake-table.js";

const T0 = new Date("2026-11-20T10:00:00Z");
const RUN = "run-1";
const MAX = 180;
const scenario: FaultScenario = { id: "s1", maxDurationSeconds: MAX, fault: { kind: "fis", actions: [] } };
const at = (s: number) => new Date(T0.getTime() + s * 1000);
/** Fault start: the first tick at the warm-up (3.2). */
const INJ = 3;

async function setup(
  opts: {
    kick?: () => Promise<void>;
    pageAlarmOk?: (scenarioId: string, runId: string) => Promise<void>;
    rearm?: (scenarioId: string, runId: string) => Promise<string[]>;
  } = {},
) {
  const table = createFakeTable();
  const store: StoreCtx = { client: table, table: "drill" };
  await putRun(
    store,
    newRunRecord({ runId: RUN, scenarioId: "s1", channel: "web", pageAlarmArn: "arn:fake", maxDurationSeconds: MAX, now: T0 }),
  );
  await acquireLock(store, RUN, T0);
  const s = {
    clock: T0,
    page: "ALARM" as AlarmState,
    latency: "OK" as AlarmState,
    alarmReads: 0,
    safety: "OK" as AlarmState,
    over: { over: false } as FaultOver,
    loadgen: [] as string[],
    faultCalls: [] as string[],
    logs: [] as string[],
  };
  const fault: Fault = {
    async inject() {
      s.faultCalls.push("inject");
      return { faultStart: s.clock.toISOString(), experimentId: "exp-1" };
    },
    async remove() {
      s.faultCalls.push("remove");
    },
    async isOver() {
      return s.over;
    },
  };
  const worker = createWorker({
    store,
    scenario: (id) => (id === "s1" ? scenario : undefined),
    faults: { fis: fault, flag: fault },
    loadgenOn: async () => void s.loadgen.push("on"),
    loadgenOff: async () => void s.loadgen.push("off"),
    ...(opts.kick ? { kickLoadgen: async () => { s.loadgen.push("kick"); await opts.kick!(); } } : {}),
    pageAlarms: async () => {
      s.alarmReads++;
      return { errors: s.page, latency: s.latency };
    },
    safetyAlarm: async () => s.safety,
    ...(opts.pageAlarmOk ? { pageAlarmOk: opts.pageAlarmOk } : {}),
    ...(opts.rearm ? { rearmPageAlarm: opts.rearm } : {}),
    now: () => s.clock,
    log: (msg) => void s.logs.push(msg),
  });
  const tickAt = (sec: number) => {
    s.clock = at(sec);
    return worker.tick(RUN);
  };
  return { table, store, s, worker, tickAt };
}

async function toInjecting(ctx: Awaited<ReturnType<typeof setup>>) {
  await ctx.worker.begin(RUN);
  expect((await ctx.tickAt(INJ - 1)).phase).toBe("warming");
  expect((await ctx.tickAt(INJ)).phase).toBe("injecting");
}

describe("drill worker", () => {
  it("timing constants: warm-up 3 s, settle cap 300 s", () => {
    expect(WARMUP_SECONDS).toBe(3);
    expect(SETTLE_CAP_SECONDS).toBe(300);
  });

  it("begin turns load gen on and keeps warming; tick injects on the first tick at or after 3 s", async () => {
    const c = await setup();
    await c.worker.begin(RUN);
    expect((await c.tickAt(2.999)).phase).toBe("warming");
    expect(c.s.faultCalls).toEqual([]);
    expect((await c.tickAt(INJ)).phase).toBe("injecting");
    const run = (await getRun(c.store, RUN))!;
    expect(c.s.loadgen).toEqual(["on"]);
    expect(run.experimentId).toBe("exp-1");
    expect(run.faultStartedAt).toBe(at(INJ).toISOString());
    expect(run.phaseStartedAt.injecting).toBe(at(INJ).toISOString());
  });

  it("begin kicks the load gen once, after load gen on", async () => {
    let calls = 0;
    const c = await setup({ kick: async () => void calls++ });
    expect((await c.worker.begin(RUN)).phase).toBe("warming");
    expect(calls).toBe(1);
    expect(c.s.loadgen).toEqual(["on", "kick"]);
  });

  it("begin still succeeds and logs when the load gen kick throws", async () => {
    const c = await setup({
      kick: async () => {
        throw Object.assign(new Error("denied"), { name: "AccessDeniedException" });
      },
    });
    expect((await c.worker.begin(RUN)).phase).toBe("warming");
    expect(c.s.logs).toContain("loadgen_kick_failed");
    expect((await c.tickAt(INJ)).phase).toBe("injecting");
  });

  it("begin without a configured load gen function does not kick", async () => {
    const c = await setup();
    await c.worker.begin(RUN);
    expect(c.s.loadgen).toEqual(["on"]);
    expect(c.s.logs).not.toContain("loadgen_kick_failed");
  });

  it("max_duration ends injecting; recovering moves to done on the next tick with no alarm read", async () => {
    const c = await setup();
    await toInjecting(c);
    expect((await c.tickAt(INJ + MAX - 1)).phase).toBe("injecting");
    expect((await c.tickAt(INJ + MAX)).phase).toBe("recovering");
    expect(c.s.faultCalls).toContain("remove");
    c.s.alarmReads = 0;
    expect((await c.tickAt(INJ + MAX + 3)).phase).toBe("done");
    const run = (await getRun(c.store, RUN))!;
    expect(run.endReason).toBe("max_duration");
    expect(run.settledAt).toBeUndefined();
    expect(c.s.alarmReads).toBe(0);
    expect(c.s.loadgen).toEqual(["on"]);
    expect(await getLiveLock(c.store, at(INJ + MAX + 3))).not.toBeNull();
  });

  it("fast settle: sets the page alarm OK once, after the fault is removed", async () => {
    const calls: string[] = [];
    const c = await setup({ pageAlarmOk: async (sc, run) => void calls.push(`${sc}:${run}`) });
    await toInjecting(c);
    expect(calls).toEqual([]);
    expect((await c.tickAt(INJ + MAX)).phase).toBe("recovering");
    expect(c.s.faultCalls).toContain("remove");
    expect(calls).toEqual(["s1:run-1"]);
    expect(c.s.logs).toContain("page_alarm_ok");
  });

  it("re-arm: called once when the fault goes on, after inject", async () => {
    const calls: string[] = [];
    const c = await setup({
      rearm: async (sc, run) => {
        calls.push(`${sc}:${run}:${c.s.faultCalls.join(",")}`);
        return ["burn-long"];
      },
    });
    await c.worker.begin(RUN);
    await c.tickAt(1);
    expect(calls).toEqual([]);
    await toInjecting(c);
    expect(calls).toEqual(["s1:run-1:inject"]);
    expect(c.s.logs).toContain("page_alarm_rearmed");
    await c.tickAt(INJ + 10);
    expect(calls).toHaveLength(1);
  });

  it("re-arm failing is logged and the run keeps injecting", async () => {
    const c = await setup({
      rearm: async () => {
        throw Object.assign(new Error("denied"), { name: "AccessDenied" });
      },
    });
    await toInjecting(c);
    expect((await getRun(c.store, RUN))!.phase).toBe("injecting");
    expect(c.s.logs).toContain("page_alarm_rearm_failed");
  });

  it("fast settle failing is logged and does not fail the run", async () => {
    const c = await setup({
      pageAlarmOk: async () => {
        throw Object.assign(new Error("denied"), { name: "AccessDenied" });
      },
    });
    await toInjecting(c);
    expect((await c.tickAt(INJ + MAX)).phase).toBe("recovering");
    expect(c.s.logs).toContain("page_alarm_ok_failed");
  });

  it("fast settle is not called when End fault comes in warming (no fault to remove)", async () => {
    const calls: string[] = [];
    const c = await setup({ pageAlarmOk: async () => void calls.push("ok") });
    await c.worker.begin(RUN);
    await requestEnd(c.store, RUN, at(1));
    await c.tickAt(2);
    expect(calls).toEqual([]);
  });

  describe("settle", () => {
    const toDone = async () => {
      const c = await setup();
      await toInjecting(c);
      await c.tickAt(INJ + MAX);
      await c.tickAt(INJ + MAX + 3);
      return { c, doneAt: INJ + MAX + 3 };
    };
    const settleAt = (c: Awaited<ReturnType<typeof setup>>, sec: number) => {
      c.s.clock = at(sec);
      return c.worker.settle(RUN);
    };

    it("ALARM on either page alarm gives settled false and changes nothing", async () => {
      const { c, doneAt } = await toDone();
      c.s.page = "OK";
      c.s.latency = "ALARM";
      expect(await settleAt(c, doneAt + 15)).toEqual({ runId: RUN, phase: "done", settled: false });
      expect(c.s.loadgen).toEqual(["on"]);
      expect(await getLiveLock(c.store, at(doneAt + 15))).not.toBeNull();
      expect((await getRun(c.store, RUN))!.settledAt).toBeUndefined();
    });

    it("OK gives load gen off, lock released and settledAt", async () => {
      const { c, doneAt } = await toDone();
      c.s.page = "OK";
      expect((await settleAt(c, doneAt + 15)).settled).toBe(true);
      expect(c.s.loadgen).toEqual(["on", "off"]);
      expect(await getLiveLock(c.store, at(doneAt + 15))).toBeNull();
      expect((await getRun(c.store, RUN))!.settledAt).toBe(at(doneAt + 15).toISOString());
    });

    it("INSUFFICIENT_DATA counts as OK", async () => {
      const { c, doneAt } = await toDone();
      c.s.page = "INSUFFICIENT_DATA";
      expect((await settleAt(c, doneAt + 15)).settled).toBe(true);
    });

    it("300 s in ALARM since endedAt settles and logs settle_capped", async () => {
      const { c, doneAt } = await toDone();
      expect((await settleAt(c, doneAt + SETTLE_CAP_SECONDS - 1)).settled).toBe(false);
      expect((await settleAt(c, doneAt + SETTLE_CAP_SECONDS)).settled).toBe(true);
      expect(c.s.logs).toContain("settle_capped");
      expect(c.s.loadgen).toEqual(["on", "off"]);
      expect((await getRun(c.store, RUN))!.settledAt).toBeDefined();
    });

    it("a second settle changes nothing", async () => {
      const { c, doneAt } = await toDone();
      c.s.page = "OK";
      await settleAt(c, doneAt + 15);
      const before = structuredClone(c.table.items.get(key("RUN", RUN)));
      expect(await settleAt(c, doneAt + 30)).toEqual({ runId: RUN, phase: "done", settled: true });
      expect(c.s.loadgen).toEqual(["on", "off"]);
      expect(c.table.items.get(key("RUN", RUN))).toEqual(before);
    });
  });

  it("safety alarm ends injecting and warming", async () => {
    const c = await setup();
    await toInjecting(c);
    c.s.safety = "ALARM";
    expect((await c.tickAt(INJ + 10)).phase).toBe("recovering");
    expect((await getRun(c.store, RUN))!.endReason).toBe("safety_alarm");

    const w = await setup();
    await w.worker.begin(RUN);
    w.s.safety = "ALARM";
    expect((await w.tickAt(10)).phase).toBe("recovering");
    expect(w.s.faultCalls).toEqual([]);
    expect((await w.tickAt(13)).phase).toBe("done");
    expect(w.s.loadgen).toEqual(["on"]);
    expect((await getRun(w.store, RUN))!.endReason).toBe("safety_alarm");
  });

  it("End fault in warming injects nothing and ends as `ended`", async () => {
    const c = await setup();
    await c.worker.begin(RUN);
    await requestEnd(c.store, RUN, at(5));
    expect((await c.tickAt(10)).phase).toBe("recovering");
    expect((await c.tickAt(13)).phase).toBe("done");
    expect(c.s.faultCalls).toEqual([]);
    expect((await getRun(c.store, RUN))!.endReason).toBe("ended");
  });

  it("End fault in injecting wins over safety alarm and max duration", async () => {
    const c = await setup();
    await toInjecting(c);
    c.s.safety = "ALARM";
    await requestEnd(c.store, RUN, at(INJ + 10));
    expect((await c.tickAt(INJ + MAX)).phase).toBe("recovering");
    expect((await getRun(c.store, RUN))!.endReason).toBe("ended");
  });

  it("experiment over on its own gives max_duration; failed keeps load gen on until settle", async () => {
    const a = await setup();
    await toInjecting(a);
    a.s.over = { over: true, reason: "max_duration" };
    expect((await a.tickAt(100)).phase).toBe("recovering");
    expect((await getRun(a.store, RUN))!.endReason).toBe("max_duration");

    const b = await setup();
    await toInjecting(b);
    b.s.over = { over: true, reason: "failed" };
    expect((await b.tickAt(100)).phase).toBe("recovering");
    expect((await getRun(b.store, RUN))!.endReason).toBe("failed");
    expect((await getRun(b.store, RUN))!.failure).toBeUndefined();
    expect(b.s.loadgen).toEqual(["on"]);
    expect(await getLiveLock(b.store, at(100))).not.toBeNull();
  });

  it("End fault written between a tick's read and write is kept and honoured next tick", async () => {
    const c = await setup();
    await c.worker.begin(RUN);
    c.table.beforeNextUpdate = () => {
      const item = c.table.items.get(key("RUN", RUN))!;
      item.endRequestedAt = at(INJ).toISOString();
    };
    expect((await c.tickAt(INJ)).phase).toBe("injecting");
    expect((await getRun(c.store, RUN))!.endRequestedAt).toBe(at(INJ).toISOString());
    expect((await c.tickAt(INJ + 10)).phase).toBe("recovering");
    expect((await getRun(c.store, RUN))!.endReason).toBe("ended");
  });

  it("a conditional write failure does not fail the run and returns the stored phase", async () => {
    const c = await setup();
    await toInjecting(c);
    c.table.beforeNextUpdate = () => {
      const item = c.table.items.get(key("RUN", RUN))!;
      item.phase = "recovering";
      item.endReason = "failed";
    };
    c.s.over = { over: true, reason: "max_duration" };
    const out = await c.tickAt(100);
    expect(out.phase).toBe("recovering");
    expect((await getRun(c.store, RUN))!.endReason).toBe("failed");
  });

  it("tick on a done run changes nothing", async () => {
    const c = await setup();
    await c.worker.begin(RUN);
    await requestEnd(c.store, RUN, at(1));
    await c.tickAt(10);
    await c.tickAt(20);
    const before = structuredClone(c.table.items.get(key("RUN", RUN)));
    expect((await c.tickAt(30)).phase).toBe("done");
    expect(c.table.items.get(key("RUN", RUN))).toEqual(before);
  });

  it("cleanup op sets failed, turns load gen off and releases the lock", async () => {
    const c = await setup();
    await toInjecting(c);
    const out = await c.worker.cleanup(RUN);
    expect(out.phase).toBe("done");
    expect((await getRun(c.store, RUN))!.endReason).toBe("failed");
    expect((await getRun(c.store, RUN))!.failure).toBe("worker_error");
    expect(c.s.loadgen).toContain("off");
    expect(await getLiveLock(c.store, at(INJ + 10))).toBeNull();
    expect((await getRun(c.store, RUN))!.settledAt).toBeDefined();
  });

  it("cleanup sets settledAt on a run that already has an endReason", async () => {
    const c = await setup();
    await toInjecting(c);
    await requestEnd(c.store, RUN, at(INJ + 5));
    await c.tickAt(INJ + 10);
    await c.tickAt(INJ + 13);
    await c.worker.cleanup(RUN);
    const run = (await getRun(c.store, RUN))!;
    expect(run.endReason).toBe("ended");
    expect(run.settledAt).toBeDefined();
  });

  it("cleanup op passes the caught error name through to the failure code", async () => {
    const c = await setup();
    await c.worker.begin(RUN);
    await c.worker.cleanup(RUN, "FaultStartDenied");
    expect((await getRun(c.store, RUN))!.failure).toBe("fault_start_denied");
  });
});
