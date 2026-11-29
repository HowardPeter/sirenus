import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { describe, expect, it } from "vitest";
import { cleanup, failureFor, type CleanupDeps } from "../../src/drill/cleanup.js";
import {
  RUN_TAG,
  createFisFault,
  createFlagFault,
  type Fault,
  type FaultScenario,
  type FisApi,
  type FisExperiment,
} from "../../src/drill/faults.js";
import { enterPhase, newRunRecord, withEndReason } from "../../src/drill/run.js";
import { acquireLock, getLiveLock, getRun, putRun, type StoreCtx } from "../../src/drill/store.js";
import { createFakeTable } from "./fake-table.js";

const T0 = new Date("2026-11-20T10:00:00Z");
const fisScenario: FaultScenario = { id: "the-regex", maxDurationSeconds: 180, fault: { kind: "fis", actions: [] } };
const flagScenario: FaultScenario = {
  id: "flag-test",
  maxDurationSeconds: 180,
  fault: { kind: "flag", mode: "db-timeout", rate: 0.3 },
};

function setup(scenario = fisScenario) {
  const table = createFakeTable();
  const store: StoreCtx = { client: table, table: "drill" };
  const experiments: FisExperiment[] = [];
  const stopped: string[] = [];
  const fis: FisApi = {
    async startExperiment() {
      throw new Error("unused");
    },
    async stopExperiment(id) {
      stopped.push(id);
    },
    async getExperiment(id) {
      return experiments.find((e) => e.id === id)!;
    },
    async listExperiments() {
      return experiments;
    },
  };
  const flagWrites: { until: string }[] = [];
  const calls: string[] = [];
  const deps: CleanupDeps = {
    store,
    scenario: (id) => [fisScenario, flagScenario].find((s) => s.id === id),
    faults: {
      fis: createFisFault({ fis, templates: { [fisScenario.id]: "T1" } }),
      flag: createFlagFault({ flags: { write: async (f) => void flagWrites.push(f) }, now: () => T0 }),
    },
    loadgenOff: async () => void calls.push("loadgen"),
    now: () => T0,
  };
  return { table, store, deps, experiments, stopped, flagWrites, calls, scenario };
}
type Ctx = ReturnType<typeof setup>;

async function seed(c: Ctx, id = "r1", extra: Record<string, unknown> = {}) {
  const r = {
    ...newRunRecord({ runId: id, scenarioId: c.scenario.id, channel: "web", pageAlarmArn: "a", maxDurationSeconds: 180, now: T0 }),
    ...extra,
  };
  await putRun(c.store, r);
  await acquireLock(c.store, id, T0);
}

describe("cleanup", () => {
  it("stops the experiment, turns load gen off, releases the lock and sets failed", async () => {
    const c = setup();
    c.experiments.push({ id: "E1", state: "running", tags: { [RUN_TAG]: "r1" } });
    await seed(c, "r1", { experimentId: "E1", phase: "injecting" });
    await cleanup(c.deps, "r1");
    expect(c.stopped).toEqual(["E1"]);
    expect(c.calls).toEqual(["loadgen"]);
    expect(await getLiveLock(c.store, T0)).toBeNull();
    const run = await getRun(c.store, "r1");
    expect(run?.phase).toBe("done");
    expect(run?.endReason).toBe("failed");
  });

  it("expires the flag for a flag scenario", async () => {
    const c = setup(flagScenario);
    await seed(c);
    await cleanup(c.deps, "r1");
    expect(c.flagWrites).toHaveLength(1);
    expect(c.flagWrites[0].until < T0.toISOString()).toBe(true);
  });

  it("with no stored experiment id, stops running experiments tagged with the run id only", async () => {
    const c = setup();
    c.experiments.push(
      { id: "MINE", state: "running", tags: { [RUN_TAG]: "r1" } },
      { id: "OTHER", state: "running", tags: { [RUN_TAG]: "r2" } },
      { id: "DONE", state: "completed", tags: { [RUN_TAG]: "r1" } },
    );
    await seed(c);
    await cleanup(c.deps, "r1");
    expect(c.stopped).toEqual(["MINE"]);
  });

  it("is safe to repeat and never overwrites an earlier End_Reason", async () => {
    const c = setup();
    await seed(c);
    const run = await getRun(c.store, "r1");
    const done = enterPhase(withEndReason(run!, "ended"), "done", T0);
    await c.table.send(new PutCommand({ TableName: "drill", Item: done }));
    await cleanup(c.deps, "r1");
    await cleanup(c.deps, "r1");
    expect((await getRun(c.store, "r1"))?.endReason).toBe("ended");
    expect(c.calls).toEqual(["loadgen", "loadgen"]);
  });

  describe("failure code (6.9, 6.10)", () => {
    it.each([
      ["FaultStartDenied", "fault_start_denied"],
      ["FaultStartFailed", "fault_start_failed"],
      ["AccessDeniedException", "worker_error"],
      ["States.TaskFailed", "worker_error"],
      [undefined, "worker_error"],
    ] as const)("maps %s to %s", (name, code) => {
      expect(failureFor(name)).toBe(code);
    });

    it("writes failure with End_Reason failed; a second cleanup keeps the first value", async () => {
      const c = setup();
      await seed(c);
      await cleanup(c.deps, "r1", "FaultStartDenied");
      expect(await getRun(c.store, "r1")).toMatchObject({ phase: "done", endReason: "failed", failure: "fault_start_denied" });
      await cleanup(c.deps, "r1", "States.TaskFailed");
      expect((await getRun(c.store, "r1"))?.failure).toBe("fault_start_denied");
    });

    it("a run already `ended` that later goes through cleanup has no failure", async () => {
      const c = setup();
      await seed(c);
      const run = (await getRun(c.store, "r1"))!;
      const recovering = enterPhase(withEndReason(run, "ended"), "recovering", T0);
      await c.table.send(new PutCommand({ TableName: "drill", Item: recovering }));
      await cleanup(c.deps, "r1", "FaultStartFailed");
      const after = await getRun(c.store, "r1");
      expect(after).toMatchObject({ phase: "done", endReason: "ended" });
      expect(after?.failure).toBeUndefined();
    });

    it("a run already `failed` from FIS state `failed` that later goes through cleanup has no failure", async () => {
      const c = setup();
      await seed(c);
      const run = (await getRun(c.store, "r1"))!;
      const recovering = enterPhase(withEndReason(run, "failed"), "recovering", T0);
      await c.table.send(new PutCommand({ TableName: "drill", Item: recovering }));
      await cleanup(c.deps, "r1", "FaultStartDenied");
      const after = await getRun(c.store, "r1");
      expect(after).toMatchObject({ phase: "done", endReason: "failed" });
      expect(after?.failure).toBeUndefined();
    });
  });

  describe("a failure injected in each action still attempts the rest and rethrows it", () => {
    for (const action of ["remove_fault", "loadgen_off", "release_lock"] as const) {
      it(action, async () => {
        const c = setup();
        c.experiments.push({ id: "E1", state: "running", tags: { [RUN_TAG]: "r1" } });
        await seed(c, "r1", { experimentId: "E1" });
        const boom = new Error(`boom ${action}`);
        const attempted: string[] = [];
        const fault: Fault = {
          ...c.deps.faults.fis,
          remove: async (...a) => {
            attempted.push("remove_fault");
            if (action === "remove_fault") throw boom;
            return c.deps.faults.fis.remove(...a);
          },
        };
        const deps: CleanupDeps = {
          ...c.deps,
          faults: { ...c.deps.faults, fis: fault },
          loadgenOff: async () => {
            attempted.push("loadgen_off");
            if (action === "loadgen_off") throw boom;
          },
        };
        if (action === "release_lock") {
          const orig = c.table.send.bind(c.table);
          c.table.send = async (cmd: { constructor: { name: string } }) => {
            if (cmd.constructor.name === "DeleteCommand") {
              attempted.push("release_lock");
              throw boom;
            }
            return orig(cmd);
          };
        }
        await expect(cleanup(deps, "r1")).rejects.toBe(boom);
        expect(attempted).toEqual(
          action === "release_lock"
            ? ["remove_fault", "loadgen_off", "release_lock"]
            : ["remove_fault", "loadgen_off"],
        );
        expect((await getRun(c.store, "r1"))?.endReason).toBe("failed");
      });
    }

    it("set_failed (store write fails) after the other actions ran", async () => {
      const c = setup();
      await seed(c);
      const boom = new Error("boom write");
      const orig = c.table.send.bind(c.table);
      c.table.send = async (cmd: { constructor: { name: string } }) => {
        if (cmd.constructor.name === "UpdateCommand") throw boom;
        return orig(cmd);
      };
      await expect(cleanup(c.deps, "r1")).rejects.toBe(boom);
      expect(c.calls).toEqual(["loadgen"]);
      expect(await getLiveLock(c.store, T0)).toBeNull();
    });
  });

  it("rethrows the first error when several actions fail", async () => {
    const c = setup();
    await seed(c);
    const first = new Error("first");
    const deps: CleanupDeps = {
      ...c.deps,
      faults: {
        ...c.deps.faults,
        fis: {
          ...c.deps.faults.fis,
          remove: async () => {
            throw first;
          },
        },
      },
      loadgenOff: async () => {
        throw new Error("second");
      },
    };
    await expect(cleanup(deps, "r1")).rejects.toBe(first);
  });
});
