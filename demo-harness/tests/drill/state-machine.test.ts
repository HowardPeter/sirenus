import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AlarmState } from "../../src/drill/alarms.js";
import { FaultStartDenied, type Fault, type FaultOver, type FaultScenario } from "../../src/drill/faults.js";
import { newRunRecord } from "../../src/drill/run.js";
import { acquireLock, getLiveLock, getRun, putRun, requestEnd, type StoreCtx } from "../../src/drill/store.js";
import { createWorker } from "../../src/drill-worker.js";
import { createFakeTable } from "./fake-table.js";

type State = Record<string, any>;
const aslText = readFileSync(new URL("../../drill/state-machine.asl.json", import.meta.url), "utf8");
const asl = JSON.parse(aslText) as { StartAt: string; States: Record<string, State> };

/** Minimal interpreter for the states this machine uses (Task, Wait, Choice, Succeed, Fail). */
async function execute(
  input: { runId: string },
  invoke: (payload: { op: string; runId: string; error?: string }) => Promise<{ phase: string; settled?: boolean }>,
  onWait: (seconds: number) => Promise<void>,
) {
  let data: Record<string, any> = { ...input };
  let name = asl.StartAt;
  const visited: string[] = [];
  const waits: string[] = [];
  const attempts = new Map<string, number>();
  for (let guard = 0; guard < 500; guard++) {
    visited.push(name);
    const st = asl.States[name];
    if (st.Type === "Succeed") return { status: "SUCCEEDED", visited, waits };
    if (st.Type === "Fail") return { status: "FAILED", error: st.Error as string, visited };
    if (st.Type === "Wait") {
      waits.push(name);
      await onWait(st.Seconds);
      name = st.Next;
    } else if (st.Type === "Choice") {
      const hit = st.Choices.find((c: State) => {
        const v = c.Variable.slice(2).split(".").reduce((o: any, k: string) => o?.[k], data);
        return "StringEquals" in c ? v === c.StringEquals : v === c.BooleanEquals;
      });
      name = hit ? hit.Next : st.Default;
    } else {
      // Resolve the "$.x" and "$.x.y" paths this machine uses.
      const path = (p: string) => p.slice(2).split(".").reduce<any>((o, k) => o?.[k], data);
      const payload: Record<string, any> = {};
      for (const [k, v] of Object.entries(st.Parameters.Payload as Record<string, string>)) {
        if (k.endsWith(".$")) payload[k.slice(0, -2)] = path(v);
        else payload[k] = v;
      }
      try {
        const out = await invoke(payload as { op: string; runId: string; error?: string });
        data = st.ResultPath === null ? data : { ...data, worker: { phase: out.phase, ...("settled" in out ? { settled: out.settled } : {}) } };
        name = st.Next;
      } catch (e) {
        // Lambda reports `error.name` as errorType; Step Functions uses it as the Catch Error.
        const errName = (e as Error).name;
        const matches = (r: State) => r.ErrorEquals.includes("States.ALL") || r.ErrorEquals.includes(errName);
        const retry = (st.Retry ?? []).find(matches);
        const used = attempts.get(name) ?? 0;
        if (retry && used < retry.MaxAttempts) {
          attempts.set(name, used + 1);
          continue;
        }
        const caught = (st.Catch ?? []).find(matches);
        if (!caught) return { status: "FAILED", error: errName, visited };
        if (caught.ResultPath === "$.error") data = { ...data, error: { Error: errName, Cause: (e as Error).message } };
        name = caught.Next;
      }
    }
  }
  throw new Error("state machine did not finish");
}

const T0 = new Date("2026-11-20T10:00:00Z");
const RUN = "run-1";
const scenario: FaultScenario = { id: "s1", maxDurationSeconds: 180, fault: { kind: "fis", actions: [] } };

async function setup() {
  const table = createFakeTable();
  const store: StoreCtx = { client: table, table: "drill" };
  await putRun(
    store,
    newRunRecord({ runId: RUN, scenarioId: "s1", channel: "web", pageAlarmArn: "arn:fake", maxDurationSeconds: 180, now: T0 }),
  );
  await acquireLock(store, RUN, T0);
  const s = {
    t: 0,
    page: "ALARM" as AlarmState,
    safety: "OK" as AlarmState,
    safetyThrows: false,
    over: { over: false } as FaultOver,
    loadgen: [] as string[],
    flaky: 0,
    injectError: undefined as Error | undefined,
    payloads: [] as { op: string; runId: string; error?: string }[],
  };
  const at = (sec: number) => new Date(T0.getTime() + sec * 1000);
  const fault: Fault = {
    async inject() {
      if (s.injectError) throw s.injectError;
      return { faultStart: at(s.t).toISOString(), experimentId: "exp-1" };
    },
    async remove() {},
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
    pageAlarms: async () => ({ errors: s.page, latency: "OK" }),
    safetyAlarm: async () => {
      if (s.safetyThrows) throw new Error("boom");
      return s.safety;
    },
    now: () => at(s.t),
  });
  const invoke = async (p: { op: string; runId: string; error?: string }) => {
    s.payloads.push(p);
    if (p.op === "tick" && s.flaky > 0) {
      s.flaky--;
      throw Object.assign(new Error("throttled"), { name: "Lambda.TooManyRequestsException" });
    }
    if (p.op === "cleanup") return worker.cleanup(p.runId, p.error);
    return worker[p.op as "begin" | "tick" | "settle"](p.runId);
  };
  /** Run the machine; `script(t)` changes the world each time the machine waits. */
  const run = (script: (t: number) => Promise<void> | void) =>
    execute({ runId: RUN }, invoke, async (sec) => {
      s.t += sec;
      await script(s.t);
    });
  return { store, s, run, at };
}

describe("drill state machine definition", () => {
  const tasks = Object.entries(asl.States).filter(([, st]) => st.Type === "Task");

  it("Begin waits 3 s (the warm-up) before the first Tick", () => {
    expect(asl.States.Begin.Next).toBe("WaitFirst");
    expect(asl.States.WaitFirst).toMatchObject({ Type: "Wait", Seconds: 3, Next: "Tick" });
  });

  it("the Cleanup payload carries the caught error name", () => {
    expect(asl.States.Cleanup.Parameters.Payload).toEqual({ op: "cleanup", "runId.$": "$.runId", "error.$": "$.error.Error" });
    for (const name of ["Begin", "Tick", "Settle"]) expect(asl.States[name].Catch[0].ResultPath).toBe("$.error");
  });

  it("Route: done settles, recovering waits 3 s, anything else waits 10 s", () => {
    expect(asl.States.Tick.Next).toBe("Route");
    expect(asl.States.Route.Choices).toEqual([
      { Variable: "$.worker.phase", StringEquals: "done", Next: "WaitSettle" },
      { Variable: "$.worker.phase", StringEquals: "recovering", Next: "WaitShort" },
    ]);
    expect(asl.States.Route.Default).toBe("WaitTick");
    expect(asl.States.WaitTick).toMatchObject({ Type: "Wait", Seconds: 10, Next: "Tick" });
    expect(asl.States.WaitShort).toMatchObject({ Type: "Wait", Seconds: 3, Next: "Tick" });
  });

  it("settle loop: WaitSettle 15 s, Settle, then IsSettled finishes or waits again", () => {
    expect(asl.States.WaitSettle).toMatchObject({ Type: "Wait", Seconds: 15, Next: "Settle" });
    expect(asl.States.Settle.Parameters.Payload).toEqual({ op: "settle", "runId.$": "$.runId" });
    expect(asl.States.Settle.Next).toBe("IsSettled");
    expect(asl.States.Settle.Retry).toEqual(asl.States.Tick.Retry);
    expect(asl.States.Settle.Catch).toEqual(asl.States.Tick.Catch);
    expect(asl.States.IsSettled.Choices).toEqual([{ Variable: "$.worker.settled", BooleanEquals: true, Next: "Finished" }]);
    expect(asl.States.IsSettled.Default).toBe("WaitSettle");
  });

  it("every task state except cleanup catches States.ALL into Cleanup", () => {
    for (const [name, st] of tasks) {
      if (name === "Cleanup") continue;
      expect(st.Catch, name).toEqual([expect.objectContaining({ ErrorEquals: ["States.ALL"], Next: "Cleanup" })]);
    }
  });

  it("begin, tick and settle retry twice; cleanup retries four times", () => {
    expect(asl.States.Begin.Retry[0].MaxAttempts).toBe(2);
    expect(asl.States.Tick.Retry[0].MaxAttempts).toBe(2);
    expect(asl.States.Settle.Retry[0].MaxAttempts).toBe(2);
    expect(asl.States.Cleanup.Retry[0].MaxAttempts).toBe(4);
    expect(asl.States.Cleanup.Next).toBe("RunFailed");
    expect(asl.States.Cleanup.Catch[0].Next).toBe("RunFailed");
  });

  it("the only placeholder is the worker ARN", () => {
    expect([...new Set(aslText.match(/\$\{[^}]*\}/g))]).toEqual(["${drill_worker_arn}"]);
  });
});

describe("drill state machine runs the worker", () => {
  const finished = async (c: Awaited<ReturnType<typeof setup>>, reason: string) => {
    const run = (await getRun(c.store, RUN))!;
    expect(run.phase).toBe("done");
    expect(run.endReason).toBe(reason);
    expect(c.s.loadgen).toEqual(["on", "off"]);
    expect(await getLiveLock(c.store, c.at(c.s.t))).toBeNull();
  };

  it("recovering waits 3 s, then the run is done and settles in a 15 s loop while the alarm fires", async () => {
    const c = await setup();
    const out = await c.run(async (t) => {
      if (t === 53) await requestEnd(c.store, RUN, c.at(t));
      if (t >= 100) c.s.page = "OK";
    });
    expect(out.status).toBe("SUCCEEDED");
    const v = out.visited;
    expect(v).toContain("WaitShort");
    expect(v.indexOf("WaitShort")).toBeLessThan(v.indexOf("WaitSettle"));
    expect(v.filter((x) => x === "Settle").length).toBeGreaterThan(1);
    expect(v.filter((x) => x === "WaitSettle").length).toBe(v.filter((x) => x === "Settle").length);
    expect(v.at(-2)).toBe("IsSettled");
    expect((await getRun(c.store, RUN))!.settledAt).toBeDefined();
  });

  it("End fault: ended", async () => {
    const c = await setup();
    const out = await c.run(async (t) => {
      if (t === 53) await requestEnd(c.store, RUN, c.at(t));
      if (t >= 100) c.s.page = "OK";
    });
    expect(out.status).toBe("SUCCEEDED");
    await finished(c, "ended");
  });

  it("safety alarm: safety_alarm", async () => {
    const c = await setup();
    const out = await c.run((t) => {
      if (t >= 50) c.s.safety = "ALARM";
      if (t >= 100) c.s.page = "OK";
    });
    expect(out.status).toBe("SUCCEEDED");
    await finished(c, "safety_alarm");
  });

  it("max duration: max_duration", async () => {
    const c = await setup();
    const out = await c.run((t) => {
      if (t >= 250) c.s.page = "OK";
    });
    expect(out.status).toBe("SUCCEEDED");
    await finished(c, "max_duration");
  });

  it("experiment failed: failed, then done through recovering (no cleanup branch)", async () => {
    const c = await setup();
    const out = await c.run((t) => {
      if (t >= 50) c.s.over = { over: true, reason: "failed" };
      if (t >= 100) c.s.page = "OK";
    });
    expect(out.status).toBe("SUCCEEDED");
    expect(out.visited).not.toContain("Cleanup");
    await finished(c, "failed");
  });

  it("a throttled tick is retried and the run continues", async () => {
    const c = await setup();
    c.s.flaky = 2;
    const out = await c.run((t) => {
      if (t >= 250) c.s.page = "OK";
    });
    expect(out.status).toBe("SUCCEEDED");
    expect(out.visited).not.toContain("Cleanup");
  });

  it("failure path: a worker error runs cleanup, sets failed and ends the machine in Fail", async () => {
    const c = await setup();
    const out = await c.run((t) => {
      if (t >= 50) c.s.safetyThrows = true;
    });
    expect(out.status).toBe("FAILED");
    expect(out.error).toBe("DrillFailed");
    expect(out.visited).toContain("Cleanup");
    await finished(c, "failed");
    expect((await getRun(c.store, RUN))!.failure).toBe("worker_error");
  });

  it("first tick injects 3 s after Begin", async () => {
    const c = await setup();
    await c.run(async (t) => {
      if (t >= 100) c.s.page = "OK";
      if (t === 13) await requestEnd(c.store, RUN, c.at(t));
    });
    expect(c.s.payloads.slice(0, 2).map((p) => p.op)).toEqual(["begin", "tick"]);
    expect((await getRun(c.store, RUN))!.faultStartedAt).toBe(c.at(3).toISOString());
  });

  it("access denied at fault start: cleanup gets FaultStartDenied and records fault_start_denied", async () => {
    const c = await setup();
    c.s.injectError = new FaultStartDenied("AccessDeniedException: not authorized");
    const out = await c.run(() => {});
    expect(out.status).toBe("FAILED");
    expect(c.s.payloads.find((p) => p.op === "cleanup")).toEqual({ op: "cleanup", runId: RUN, error: "FaultStartDenied" });
    await finished(c, "failed");
    expect((await getRun(c.store, RUN))!.failure).toBe("fault_start_denied");
  });
});
