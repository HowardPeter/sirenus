import type { FaultFlag, FaultMode } from "../lib/fault-flag.js";

/** Scenario fault block, as in `scenarios/*.json`. */
export type ScenarioFault =
  | { kind: "fis"; actions: unknown[] }
  | { kind: "flag"; mode: FaultMode; rate: number; latencyMs?: number };

export interface FaultScenario {
  id: string;
  maxDurationSeconds: number;
  fault: ScenarioFault;
}

/** What the fault code needs to know about a run. */
export interface FaultRun {
  runId: string;
  experimentId?: string;
}

/** Why an injected fault is over before the worker's own max-duration check. */
export type FaultOver = { over: false } | { over: true; reason: "max_duration" | "failed" };

export interface InjectResult {
  faultStart: string; // UTC ISO
  experimentId?: string; // `fis` only
}

/** One interface for both kinds. The worker never branches on kind. */
export interface Fault {
  inject(run: FaultRun, scenario: FaultScenario): Promise<InjectResult>;
  /** Idempotent. Safe with no stored experiment id (cleanup, 6.8). */
  remove(run: FaultRun, scenario: FaultScenario): Promise<void>;
  isOver(run: FaultRun): Promise<FaultOver>;
}

export type FisState =
  | "pending"
  | "initiating"
  | "running"
  | "completed"
  | "stopping"
  | "stopped"
  | "failed"
  | "cancelled";

export interface FisExperiment {
  id: string;
  state: FisState;
  tags: Record<string, string>;
}

/** Thin seam over the FIS SDK; the worker wires the real client. */
export interface FisApi {
  /** Must be idempotent per `clientToken` (FIS returns the same experiment). */
  startExperiment(input: {
    templateId: string;
    clientToken: string;
    tags: Record<string, string>;
  }): Promise<FisExperiment>;
  stopExperiment(id: string): Promise<void>;
  getExperiment(id: string): Promise<FisExperiment>;
  listExperiments(templateId: string): Promise<FisExperiment[]>;
}

/** Thin seam over the SSM fault switch parameter. */
export interface FlagWriter {
  write(flag: FaultFlag): Promise<void>;
}

export const RUN_TAG = "sirenus-drill-run";

/** AWS error names that mean "not allowed" (design: Failure plumbing). */
const ACCESS_ERROR_NAMES = new Set(["AccessDeniedException", "UnauthorizedOperation"]);

function isAccessError(err: unknown): boolean {
  const name = err instanceof Error ? err.name : "";
  return ACCESS_ERROR_NAMES.has(name) || name.includes("AccessDenied");
}

/**
 * The fault start call was refused for lack of access. `name` is set explicitly: Step Functions
 * reads the Catch `Error` from `error.name`, and a subclass without it reports "Error" (6.9).
 */
export class FaultStartDenied extends Error {
  override readonly name = "FaultStartDenied";
}

/** Any other error from the fault start call. `name` is set explicitly (see FaultStartDenied). */
export class FaultStartFailed extends Error {
  override readonly name = "FaultStartFailed";
}

/** Runs the fault start call and rethrows its error under a fixed name (6.9). */
async function startingFault<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (err) {
    const cause = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    throw isAccessError(err)
      ? new FaultStartDenied(cause, { cause: err })
      : new FaultStartFailed(cause, { cause: err });
  }
}

const ACTIVE: readonly FisState[] = ["pending", "initiating", "running"];

function isActive(state: FisState): boolean {
  return ACTIVE.includes(state);
}

export function createFisFault(opts: {
  fis: FisApi;
  /** scenario id -> template id (`FIS_TEMPLATES`) */
  templates: Record<string, string>;
}): Fault {
  const templateFor = (scenarioId: string): string => {
    const id = opts.templates[scenarioId];
    if (!id) throw new Error(`no FIS template for scenario ${scenarioId}`);
    return id;
  };

  return {
    async inject(run, scenario) {
      const faultStart = new Date().toISOString();
      const templateId = templateFor(scenario.id);
      const exp = await startingFault(() =>
        opts.fis.startExperiment({ templateId, clientToken: run.runId, tags: { [RUN_TAG]: run.runId } }),
      );
      return { faultStart, experimentId: exp.id };
    },

    async remove(run, scenario) {
      if (run.experimentId) {
        const exp = await opts.fis.getExperiment(run.experimentId);
        if (isActive(exp.state)) await opts.fis.stopExperiment(exp.id);
        return;
      }
      // No stored id: find this run's experiments by tag (6.8).
      const list = await opts.fis.listExperiments(templateFor(scenario.id));
      for (const exp of list) {
        if (exp.tags[RUN_TAG] === run.runId && isActive(exp.state)) {
          await opts.fis.stopExperiment(exp.id);
        }
      }
    },

    async isOver(run) {
      if (!run.experimentId) return { over: false };
      const { state } = await opts.fis.getExperiment(run.experimentId);
      if (state === "failed") return { over: true, reason: "failed" };
      if (state === "completed" || state === "stopped" || state === "stopping" || state === "cancelled") {
        return { over: true, reason: "max_duration" };
      }
      return { over: false };
    },
  };
}

export function createFlagFault(opts: { flags: FlagWriter; now?: () => Date }): Fault {
  const now = opts.now ?? (() => new Date());

  return {
    async inject(_run, scenario) {
      if (scenario.fault.kind !== "flag") throw new Error("scenario is not a flag fault");
      const start = now();
      const until = new Date(start.getTime() + scenario.maxDurationSeconds * 1000);
      const { mode, rate, latencyMs } = scenario.fault;
      const flag: FaultFlag = { mode, rate, until: until.toISOString() };
      if (latencyMs !== undefined) flag.latencyMs = latencyMs;
      await startingFault(() => opts.flags.write(flag));
      return { faultStart: start.toISOString() };
    },

    async remove(_run, scenario) {
      if (scenario.fault.kind !== "flag") throw new Error("scenario is not a flag fault");
      const { mode, rate } = scenario.fault;
      // Already expired: the fault switch treats it as no fault.
      await opts.flags.write({ mode, rate, until: new Date(now().getTime() - 1000).toISOString() });
    },

    // The worker's own max-duration check ends flag runs; `until` is the backstop.
    async isOver() {
      return { over: false };
    },
  };
}

/** Picks the implementation by the scenario's fault kind. */
export function faultFor(scenario: FaultScenario, impls: { fis: Fault; flag: Fault }): Fault {
  return impls[scenario.fault.kind];
}
