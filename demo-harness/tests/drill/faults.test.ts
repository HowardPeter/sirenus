import { describe, expect, it } from "vitest";
import type { FaultFlag } from "../../src/lib/fault-flag.js";
import {
  FaultStartDenied,
  FaultStartFailed,
  RUN_TAG,
  createFisFault,
  createFlagFault,
  faultFor,
  type FaultScenario,
  type FisApi,
  type FisExperiment,
  type FisState,
} from "../../src/drill/faults.js";

/** In-memory FIS with the real idempotency rule: same clientToken, same experiment. */
function fakeFis() {
  const byToken = new Map<string, FisExperiment>();
  let n = 0;
  const api: FisApi = {
    async startExperiment({ clientToken, tags }) {
      let exp = byToken.get(clientToken);
      if (!exp) {
        exp = { id: `EXP${++n}`, state: "running", tags };
        byToken.set(clientToken, exp);
      }
      return exp;
    },
    async stopExperiment(id) {
      for (const e of byToken.values()) if (e.id === id) e.state = "stopping";
    },
    async getExperiment(id) {
      return [...byToken.values()].find((e) => e.id === id)!;
    },
    async listExperiments() {
      return [...byToken.values()];
    },
  };
  return { api, all: () => [...byToken.values()] };
}

const fisScenario: FaultScenario = {
  id: "the-regex",
  maxDurationSeconds: 180,
  fault: { kind: "fis", actions: [] },
};
const flagScenario: FaultScenario = {
  id: "flag-test",
  maxDurationSeconds: 180,
  fault: { kind: "flag", mode: "db-timeout", rate: 0.3 },
};

describe("fis fault", () => {
  it("a retried inject leaves one running experiment, tagged and tokened with the run id", async () => {
    const { api, all } = fakeFis();
    const fault = createFisFault({ fis: api, templates: { "the-regex": "T1" } });
    const a = await fault.inject({ runId: "run-1" }, fisScenario);
    const b = await fault.inject({ runId: "run-1" }, fisScenario);
    expect(b.experimentId).toBe(a.experimentId);
    expect(all()).toHaveLength(1);
    expect(all()[0].tags[RUN_TAG]).toBe("run-1");
  });

  it("remove stops a running experiment only", async () => {
    const { api, all } = fakeFis();
    const fault = createFisFault({ fis: api, templates: { "the-regex": "T1" } });
    const { experimentId } = await fault.inject({ runId: "run-1" }, fisScenario);
    await fault.remove({ runId: "run-1", experimentId }, fisScenario);
    expect(all()[0].state).toBe("stopping");
    all()[0].state = "completed";
    await fault.remove({ runId: "run-1", experimentId }, fisScenario);
    expect(all()[0].state).toBe("completed");
  });

  it("remove with no stored id stops only experiments tagged with the run id", async () => {
    const { api, all } = fakeFis();
    const fault = createFisFault({ fis: api, templates: { "the-regex": "T1" } });
    await fault.inject({ runId: "run-1" }, fisScenario);
    await fault.inject({ runId: "run-2" }, fisScenario);
    await fault.remove({ runId: "run-1" }, fisScenario);
    expect(all().map((e) => e.state)).toEqual(["stopping", "running"]);
  });

  it.each<[FisState, unknown]>([
    ["running", { over: false }],
    ["completed", { over: true, reason: "max_duration" }],
    ["stopped", { over: true, reason: "max_duration" }],
    ["failed", { over: true, reason: "failed" }],
  ])("isOver on %s", async (state, expected) => {
    const { api, all } = fakeFis();
    const fault = createFisFault({ fis: api, templates: { "the-regex": "T1" } });
    const { experimentId } = await fault.inject({ runId: "run-1" }, fisScenario);
    all()[0].state = state;
    expect(await fault.isOver({ runId: "run-1", experimentId })).toEqual(expected);
  });
});

describe("flag fault", () => {
  it("inject writes the flag with until = fault start + max duration", async () => {
    const written: FaultFlag[] = [];
    const t0 = new Date("2026-11-20T10:00:00.000Z");
    const fault = createFlagFault({ flags: { write: async (f) => void written.push(f) }, now: () => t0 });
    const res = await fault.inject({ runId: "r" }, flagScenario);
    expect(res.faultStart).toBe("2026-11-20T10:00:00.000Z");
    expect(written[0]).toEqual({ mode: "db-timeout", rate: 0.3, until: "2026-11-20T10:03:00.000Z" });
  });

  it("remove writes an already expired flag", async () => {
    const written: FaultFlag[] = [];
    const t0 = new Date("2026-11-20T10:05:00.000Z");
    const fault = createFlagFault({ flags: { write: async (f) => void written.push(f) }, now: () => t0 });
    await fault.remove({ runId: "r" }, flagScenario);
    expect(Date.parse(written[0].until)).toBeLessThan(t0.getTime());
  });
});

describe("fault start errors are rethrown under a fixed name (6.9)", () => {
  const awsError = (name: string) => Object.assign(new Error(`${name} message`), { name });
  const failingFis = (err: Error): FisApi => ({
    ...fakeFis().api,
    async startExperiment() {
      throw err;
    },
  });
  const failingFlag = (err: Error) =>
    createFlagFault({
      flags: {
        write: async () => {
          throw err;
        },
      },
    });

  it.each([
    ["AccessDeniedException", "FaultStartDenied"],
    ["UnauthorizedOperation", "FaultStartDenied"],
    ["IamAccessDeniedFault", "FaultStartDenied"],
    ["ValidationException", "FaultStartFailed"],
    ["ThrottlingException", "FaultStartFailed"],
  ])("fis: %s from StartExperiment becomes %s", async (from, to) => {
    const fault = createFisFault({ fis: failingFis(awsError(from)), templates: { "the-regex": "T1" } });
    const err = await fault.inject({ runId: "r" }, fisScenario).catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(to === "FaultStartDenied" ? FaultStartDenied : FaultStartFailed);
    // Step Functions reads the Catch Error from `name`; a subclass without it reports "Error".
    expect(err.name).toBe(to);
  });

  it.each([
    ["AccessDeniedException", "FaultStartDenied"],
    ["ParameterLimitExceeded", "FaultStartFailed"],
  ])("flag: %s from the flag write becomes %s", async (from, to) => {
    const err = await failingFlag(awsError(from))
      .inject({ runId: "r" }, flagScenario)
      .catch((e: unknown) => e as Error);
    expect(err.name).toBe(to);
  });

  it("a plain Error from the start call becomes FaultStartFailed", async () => {
    const fault = createFisFault({ fis: failingFis(new Error("socket hang up")), templates: { "the-regex": "T1" } });
    const err = await fault.inject({ runId: "r" }, fisScenario).catch((e: unknown) => e as Error);
    expect(err.name).toBe("FaultStartFailed");
  });

  it("other steps throw as before (missing template, remove)", async () => {
    const fault = createFisFault({ fis: fakeFis().api, templates: {} });
    const err = await fault.inject({ runId: "r" }, fisScenario).catch((e: unknown) => e as Error);
    expect(err.name).toBe("Error");
    const denied = awsError("AccessDeniedException");
    const fis = { ...fakeFis().api, getExperiment: async () => Promise.reject(denied) };
    const f2 = createFisFault({ fis, templates: { "the-regex": "T1" } });
    await expect(f2.remove({ runId: "r", experimentId: "E1" }, fisScenario)).rejects.toBe(denied);
  });
});

it("faultFor picks the implementation by kind", () => {
  const impls = { fis: { tag: "fis" }, flag: { tag: "flag" } } as never;
  expect(faultFor(flagScenario, impls)).toEqual({ tag: "flag" });
  expect(faultFor(fisScenario, impls)).toEqual({ tag: "fis" });
});
