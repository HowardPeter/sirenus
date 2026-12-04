// Drill_Worker: one step of a run per call (design: Architecture, Run flow).
// All state is read from the run record; writes are conditional UpdateItem only (saveRun).
import { InvokeCommand, LambdaClient } from "@aws-sdk/client-lambda";
import { SchedulerClient } from "@aws-sdk/client-scheduler";
import { createFisApi, createFlagWriter } from "./drill/adapters.js";
import {
  checkScenarioAlarms,
  getPageAlarmStates,
  getSafetyAlarmState,
  parsePageAlarms,
  rearmPageAlarm,
  setPageAlarmOk,
  type AlarmState,
} from "./drill/alarms.js";
import { cleanup } from "./drill/cleanup.js";
import {
  createFisFault,
  createFlagFault,
  faultFor,
  type Fault,
  type FaultScenario,
} from "./drill/faults.js";
import { loadgenOff, loadgenOn, loadgenScheduleFromEnv, type SchedulerLike } from "./drill/loadgen-switch.js";
import { SETTLE_CAP_SECONDS, WARMUP_SECONDS, enterPhase, withEndReason, type EndReason, type Phase, type RunRecord } from "./drill/run.js";
import { getRun, markSettled, releaseLock, saveRun, createStoreCtx, type StoreCtx } from "./drill/store.js";
import { SCENARIOS, getScenario } from "./drill/scenarios.js";

export { SETTLE_CAP_SECONDS };

/** `error` is the caught error name, sent by the state machine to `cleanup` only (6.9). */
export type WorkerEvent = { op: "begin" | "tick" | "settle" | "cleanup"; runId: string; error?: string };
export interface WorkerResult {
  runId: string;
  phase: Phase;
}
export interface SettleResult extends WorkerResult {
  settled: boolean;
}

export interface WorkerDeps {
  store: StoreCtx;
  scenario: (id: string) => FaultScenario | undefined;
  faults: { fis: Fault; flag: Fault };
  loadgenOn: () => Promise<void>;
  loadgenOff: () => Promise<void>;
  /** One async load gen invoke so traffic starts at once; absent when not configured (3.9, 3.11). */
  kickLoadgen?: () => Promise<void>;
  /** State of every page alarm, by key. */
  pageAlarms: () => Promise<Record<string, AlarmState>>;
  safetyAlarm: () => Promise<AlarmState>;
  /**
   * Fast settle (owner request, demo only): set the run's page alarm to OK after its fault was
   * removed. Best effort; absent means wait for the alarm as before.
   */
  pageAlarmOk?: (scenarioId: string, runId: string) => Promise<void>;
  /**
   * Re-arm (demo only): when the fault goes on, reset child alarms left in ALARM by an earlier run
   * so the page alarm can fire (see rearmPageAlarm). Best effort; returns the children reset.
   */
  rearmPageAlarm?: (scenarioId: string, runId: string) => Promise<string[]>;
  now?: () => Date;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

const secondsSince = (iso: string | undefined, now: Date): number =>
  iso ? (now.getTime() - new Date(iso).getTime()) / 1000 : 0;

export function createWorker(deps: WorkerDeps) {
  const clock = deps.now ?? (() => new Date());
  const log = deps.log ?? (() => {});

  const load = async (runId: string): Promise<RunRecord> => {
    const run = await getRun(deps.store, runId);
    if (!run) throw new Error(`run not found: ${runId}`);
    return run;
  };
  const scenarioOf = (run: RunRecord): FaultScenario => {
    const s = deps.scenario(run.scenarioId);
    if (!s) throw new Error(`unknown scenario ${run.scenarioId}`);
    return s;
  };

  /** Save; a failed phase condition is not an error: return the stored phase (design: Overview). */
  const save = async (before: RunRecord, after: RunRecord, op: string): Promise<Phase> => {
    if (await saveRun(deps.store, before, after)) {
      log("worker_step", { runId: before.sk, op, phase: after.phase, outcome: "saved" });
      return after.phase;
    }
    const stored = await load(before.sk);
    log("worker_step", { runId: before.sk, op, phase: stored.phase, outcome: "condition_failed" });
    return stored.phase;
  };

  /** Remove the fault and move an `injecting` or `warming` run to `recovering` (3.4, 5.1). */
  const endFault = async (run: RunRecord, reason: EndReason): Promise<Phase> => {
    const now = clock();
    if (run.phase === "injecting") {
      const scenario = scenarioOf(run);
      await faultFor(scenario, deps.faults).remove({ runId: run.sk, experimentId: run.experimentId }, scenario);
    }
    let next = withEndReason(run, reason);
    if (run.phase === "injecting") next = { ...next, faultEndedAt: now.toISOString() };
    const phase = await save(run, enterPhase(next, "recovering", now), "tick");
    if (run.phase === "injecting" && deps.pageAlarmOk) {
      try {
        await deps.pageAlarmOk(run.scenarioId, run.sk);
        log("page_alarm_ok", { runId: run.sk });
      } catch (err) {
        log("page_alarm_ok_failed", { runId: run.sk, error: err instanceof Error ? err.name : String(err) });
      }
    }
    return phase;
  };

  return {
    /** Load gen on; make sure the warming start is stamped (3.1, 3.8). */
    async begin(runId: string): Promise<WorkerResult> {
      const run = await load(runId);
      if (run.phase === "done") return { runId, phase: run.phase };
      await deps.loadgenOn();
      if (deps.kickLoadgen) {
        // Best effort: the schedule still starts traffic within 60 s (3.10).
        try {
          await deps.kickLoadgen();
        } catch (err) {
          log("loadgen_kick_failed", { runId, error: err instanceof Error ? err.name : String(err) });
        }
      }
      let phase: Phase = run.phase;
      if (!run.phaseStartedAt.warming) {
        const t = clock().toISOString();
        phase = await save(run, { ...run, phaseStartedAt: { ...run.phaseStartedAt, warming: t } }, "begin");
      }
      return { runId, phase };
    },

    async tick(runId: string): Promise<WorkerResult> {
      const run = await load(runId);
      const now = clock();
      let phase: Phase = run.phase;

      if (run.phase === "warming") {
        if (run.endRequestedAt) phase = await endFault(run, "ended");
        else if ((await deps.safetyAlarm()) === "ALARM") phase = await endFault(run, "safety_alarm");
        else if (secondsSince(run.phaseStartedAt.warming ?? run.requestedAt, now) >= WARMUP_SECONDS) {
          const scenario = scenarioOf(run);
          const out = await faultFor(scenario, deps.faults).inject({ runId, experimentId: run.experimentId }, scenario);
          const injected: RunRecord = { ...run, faultStartedAt: out.faultStart };
          if (out.experimentId) injected.experimentId = out.experimentId;
          phase = await save(run, enterPhase(injected, "injecting", now), "tick");
          if (phase === "injecting" && deps.rearmPageAlarm) {
            try {
              const reset = await deps.rearmPageAlarm(run.scenarioId, runId);
              if (reset.length > 0) log("page_alarm_rearmed", { runId, children: reset });
            } catch (err) {
              log("page_alarm_rearm_failed", { runId, error: err instanceof Error ? err.name : String(err) });
            }
          }
        }
      } else if (run.phase === "injecting") {
        // First match wins, so End_Reason is deterministic (design: order of end checks).
        const scenario = scenarioOf(run);
        const fault = faultFor(scenario, deps.faults);
        if (run.endRequestedAt) phase = await endFault(run, "ended");
        else if ((await deps.safetyAlarm()) === "ALARM") phase = await endFault(run, "safety_alarm");
        else if (secondsSince(run.faultStartedAt, now) >= run.maxDurationSeconds) phase = await endFault(run, "max_duration");
        else {
          const over = await fault.isOver({ runId, experimentId: run.experimentId });
          if (over.over) phase = await endFault(run, over.reason);
        }
      } else if (run.phase === "recovering") {
        // The fault is already removed. Load gen and the lock stay until `settle`.
        phase = await save(run, enterPhase(withEndReason(run, "ended"), "done", now), "tick");
      }
      return { runId, phase };
    },

    /** Wait in the background for the page alarm to return to OK, then free load gen and the lock. */
    async settle(runId: string): Promise<SettleResult> {
      const run = await load(runId);
      if (run.settledAt) return { runId, phase: "done", settled: true };
      const now = clock();
      // INSUFFICIENT_DATA counts as OK (design: Page alarm "OK" test).
      const states = await deps.pageAlarms();
      const firing = Object.values(states).some((s) => s === "ALARM");
      const capped = secondsSince(run.endedAt, now) >= SETTLE_CAP_SECONDS;
      if (firing && !capped) {
        log("worker_step", { runId, op: "settle", phase: run.phase, outcome: "waiting" });
        return { runId, phase: run.phase, settled: false };
      }
      if (firing) log("settle_capped", { runId });
      await deps.loadgenOff();
      await releaseLock(deps.store, runId);
      await markSettled(deps.store, runId, now);
      log("worker_step", { runId, op: "settle", phase: run.phase, outcome: "settled" });
      return { runId, phase: run.phase, settled: true };
    },

    async cleanup(runId: string, errorName?: string): Promise<WorkerResult> {
      await cleanup(
        {
          store: deps.store,
          scenario: deps.scenario,
          faults: deps.faults,
          loadgenOff: deps.loadgenOff,
          now: deps.now,
          log: deps.log,
        },
        runId,
        errorName,
      );
      return { runId, phase: (await load(runId)).phase };
    },
  };
}

function parseTemplates(raw: string | undefined): Record<string, string> {
  if (!raw) throw new Error("FIS_TEMPLATES is required");
  return JSON.parse(raw) as Record<string, string>;
}

/** Async (`Event`) invoke of the load gen; undefined when `LOADGEN_FUNCTION_ARN` is unset (3.11). */
function loadgenKickFromEnv(arn = process.env.LOADGEN_FUNCTION_ARN): (() => Promise<void>) | undefined {
  if (!arn) return undefined;
  const lambda = new LambdaClient({});
  return async () => {
    await lambda.send(new InvokeCommand({ FunctionName: arn, InvocationType: "Event" }));
  };
}

function wire(): ReturnType<typeof createWorker> {
  const alarms = parsePageAlarms();
  checkScenarioAlarms(SCENARIOS, alarms);
  const schedule = loadgenScheduleFromEnv();
  const scheduler = new SchedulerClient({}) as unknown as SchedulerLike;
  return createWorker({
    store: createStoreCtx(),
    scenario: (id) => getScenario(id) as unknown as FaultScenario | undefined,
    faults: {
      fis: createFisFault({ fis: createFisApi(), templates: parseTemplates(process.env.FIS_TEMPLATES) }),
      flag: createFlagFault({ flags: createFlagWriter() }),
    },
    loadgenOn: () => loadgenOn(scheduler, schedule),
    loadgenOff: () => loadgenOff(scheduler, schedule),
    kickLoadgen: loadgenKickFromEnv(),
    pageAlarms: () => getPageAlarmStates(alarms),
    safetyAlarm: () => getSafetyAlarmState(),
    pageAlarmOk: async (scenarioId, runId) => {
      const key = getScenario(scenarioId)?.pageAlarm;
      const alarm = key === undefined ? undefined : alarms[key];
      if (alarm === undefined) throw new Error("no page alarm for scenario");
      await setPageAlarmOk(alarm.name, runId);
    },
    rearmPageAlarm: async (scenarioId, runId) => {
      const key = getScenario(scenarioId)?.pageAlarm;
      const alarm = key === undefined ? undefined : alarms[key];
      if (alarm === undefined) throw new Error("no page alarm for scenario");
      return rearmPageAlarm(alarm, runId);
    },
    log: (msg, fields) => console.log(JSON.stringify({ msg, ...fields })),
  });
}

export async function handler(event: WorkerEvent): Promise<WorkerResult | SettleResult> {
  const worker = wire();
  switch (event.op) {
    case "begin":
      return worker.begin(event.runId);
    case "tick":
      return worker.tick(event.runId);
    case "settle":
      return worker.settle(event.runId);
    case "cleanup":
      return worker.cleanup(event.runId, event.error);
    default:
      throw new Error("unknown op");
  }
}
