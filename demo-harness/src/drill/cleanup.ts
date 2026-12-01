// Idempotent cleanup shared by the final tick and the state machine's catch branch
// (design: Error Handling). Every action is attempted; the first error is rethrown.
import { faultFor, type Fault, type FaultScenario } from "./faults.js";
import { enterPhase, withEndReason, type Failure, type RunRecord } from "./run.js";
import { getRun, markSettled, releaseLock, saveRun, type StoreCtx } from "./store.js";

export interface CleanupDeps {
  store: StoreCtx;
  /** Scenario lookup by id; undefined for an unknown id. */
  scenario: (id: string) => FaultScenario | undefined;
  faults: { fis: Fault; flag: Fault };
  loadgenOff: () => Promise<void>;
  now?: () => Date;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

const SAVE_ATTEMPTS = 3;

/**
 * Failure code from the caught error name the state machine passes in. Only `inject` renames
 * errors, so a fault-start name means the error happened at fault start (design: Failure plumbing).
 */
export function failureFor(errorName: string | undefined): Failure {
  if (errorName === "FaultStartDenied") return "fault_start_denied";
  if (errorName === "FaultStartFailed") return "fault_start_failed";
  return "worker_error";
}

/**
 * Remove the fault (stop experiment or expire flag), turn load gen off, release the lock,
 * and set End_Reason `failed` write-once (6.3, 6.4, 6.6, 6.7, 6.8). When no End_Reason is
 * stored yet, `failure` is set in the same write from `errorName` (6.9, 6.10). Safe to repeat.
 */
export async function cleanup(deps: CleanupDeps, runId: string, errorName?: string): Promise<void> {
  const now = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});
  let failed = false;
  let first: unknown;
  const attempt = async (action: string, fn: () => Promise<void>): Promise<void> => {
    try {
      await fn();
    } catch (err) {
      log("cleanup_action_failed", { runId, action, error: err instanceof Error ? err.message : String(err) });
      if (!failed) {
        failed = true;
        first = err;
      }
    }
  };

  let run: RunRecord | null = null;
  await attempt("read_run", async () => {
    run = await getRun(deps.store, runId);
  });

  // Runs even in `warming`: a failure between StartExperiment and the run write leaves
  // no experiment id, and `remove` then finds the experiment by its run tag (6.7, 6.8).
  await attempt("remove_fault", async () => {
    const r = run as RunRecord | null;
    if (!r) return;
    const scenario = deps.scenario(r.scenarioId);
    if (!scenario) throw new Error(`unknown scenario ${r.scenarioId}`);
    await faultFor(scenario, deps.faults).remove({ runId, experimentId: r.experimentId }, scenario);
  });

  await attempt("loadgen_off", () => deps.loadgenOff());

  await attempt("release_lock", async () => {
    await releaseLock(deps.store, runId);
  });

  await attempt("set_failed", async () => {
    for (let i = 0; i < SAVE_ATTEMPTS; i++) {
      const before = await getRun(deps.store, runId);
      if (!before) return;
      if (before.phase === "done" && before.endReason) return;
      // A run that already has an End_Reason keeps it and gets no failure (6.6, 6.10).
      const reasoned: RunRecord = before.endReason
        ? before
        : { ...before, endReason: "failed", failure: failureFor(errorName) };
      const after = enterPhase(withEndReason(reasoned, "failed"), "done", now());
      if (await saveRun(deps.store, before, after)) return;
    }
    throw new Error("could not record End_Reason after repeated phase changes");
  });

  // Load gen is off and the lock is free, so the run is settled (write-once).
  await attempt("set_settled", async () => {
    if (failed) return; // a retry of cleanup will get here
    const r = await getRun(deps.store, runId);
    if (r?.endReason) await markSettled(deps.store, runId, now());
  });

  if (failed) throw first;
}
