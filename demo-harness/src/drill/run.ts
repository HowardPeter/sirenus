// Run_Record type, phase transitions and the wire reply (design: Data Models).
// Pure functions only: no AWS, no clock. Callers pass `now` as a Date.

export type Phase = "warming" | "injecting" | "recovering" | "done";
export type EndReason = "ended" | "max_duration" | "safety_alarm" | "failed";
/** Short cause code of a `failed` end; never an AWS message (6.9, 6.10). */
export type Failure = "fault_start_denied" | "fault_start_failed" | "worker_error";
export type Channel = "web" | "script";

export const PHASES: readonly Phase[] = ["warming", "injecting", "recovering", "done"];

/** Warm-up before the fault is injected (3.1). */
export const WARMUP_SECONDS = 3;
/** Longest wait, after the fault is removed, for the page alarm to return to OK. */
export const SETTLE_CAP_SECONDS = 300;
/** Extra time after the cap before a run no longer reads as settling (dead execution, old runs). */
const SETTLING_GUARD_SECONDS = 120;
/** Run records expire this long after they end (7.6). */
export const RUN_TTL_DAYS = 90;

/** Time each phase started, UTC ISO. A phase that never started has no entry (3.8). */
export type PhaseTimes = Partial<Record<Phase, string>>;

/** The stored item. Holds no user name, email or token (7.2). */
export interface RunRecord {
  pk: "RUN";
  /** Run id; time-sortable. */
  sk: string;
  scenarioId: string;
  phase: Phase;
  /** Set once, by the first writer (6.6). */
  endReason?: EndReason;
  /** Set with `endReason` `failed` in one conditional write, never changed (6.10). */
  failure?: Failure;
  channel: Channel;
  pageAlarmArn: string;
  /** Copied from the scenario so the reply can compute `latestFaultEnd` without a lookup. */
  maxDurationSeconds: number;
  requestedAt: string;
  phaseStartedAt: PhaseTimes;
  /** Set when the fault is injected. */
  faultStartedAt?: string;
  /** Set when the fault is removed. */
  faultEndedAt?: string;
  endedAt?: string;
  /** Set once, when load gen is off and the lock is freed after the alarm wait. */
  settledAt?: string;
  /** FIS experiment id, `fis` kind only. */
  experimentId?: string;
  /** Written by the API only (design: End fault). */
  endRequestedAt?: string;
  /** Epoch seconds, DynamoDB TTL. Set when the run ends. */
  expiresAt?: number;
}

/** What the web receives (7.3, 7.8). */
export interface RunReply {
  runId: string;
  scenarioId: string;
  phase: Phase;
  /** Only when `phase` is `done`. */
  endReason: EndReason | null;
  /** Only when set (6.10). */
  failure?: Failure;
  phaseStartedAt: PhaseTimes;
  /** When End_Fault was accepted, or null. */
  endRequested: string | null;
  /** Never empty (7.8). */
  latestFaultEnd: string;
  pageAlarmArn: string;
  /** True while a finished run still waits for its alarm to return to OK. */
  settling: boolean;
}

const iso = (d: Date): string => d.toISOString();

/** New record in `warming` (2.1). The warming start equals the requested time. */
export function newRunRecord(args: {
  runId: string;
  scenarioId: string;
  channel: Channel;
  pageAlarmArn: string;
  maxDurationSeconds: number;
  now: Date;
}): RunRecord {
  const t = iso(args.now);
  return {
    pk: "RUN",
    sk: args.runId,
    scenarioId: args.scenarioId,
    phase: "warming",
    channel: args.channel,
    pageAlarmArn: args.pageAlarmArn,
    maxDurationSeconds: args.maxDurationSeconds,
    requestedAt: t,
    phaseStartedAt: { warming: t },
  };
}

/**
 * Move to a later phase and stamp its start. A phase that is not later is ignored,
 * so a repeated call changes nothing (P8). Entering `done` also stamps `endedAt`
 * and the TTL (7.6).
 */
export function enterPhase(run: RunRecord, phase: Phase, now: Date): RunRecord {
  if (PHASES.indexOf(phase) <= PHASES.indexOf(run.phase)) return run;
  const t = iso(now);
  const next: RunRecord = {
    ...run,
    phase,
    phaseStartedAt: { ...run.phaseStartedAt, [phase]: run.phaseStartedAt[phase] ?? t },
  };
  if (phase === "done") {
    next.endedAt = run.endedAt ?? t;
    next.expiresAt = expiresAtFor(new Date(next.endedAt));
  }
  return next;
}

/** First End_Reason wins; later calls return the record unchanged (6.6, P4). */
export function withEndReason(run: RunRecord, reason: EndReason): RunRecord {
  return run.endReason ? run : { ...run, endReason: reason };
}

/** TTL epoch seconds: end time + 90 days (7.6). */
export function expiresAtFor(ended: Date): number {
  return Math.floor(ended.getTime() / 1000) + RUN_TTL_DAYS * 86400;
}

/**
 * Latest time the fault can end: fault start + max duration; while no fault has
 * started, requested time + warm-up + max duration (7.8).
 */
export function latestFaultEnd(run: RunRecord): string {
  const base = run.faultStartedAt
    ? new Date(run.faultStartedAt).getTime()
    : new Date(run.requestedAt).getTime() + WARMUP_SECONDS * 1000;
  return iso(new Date(base + run.maxDurationSeconds * 1000));
}

/** Done, not failed, not settled, and recently ended (the guard covers old runs and a dead execution). */
function isSettling(run: RunRecord, now: Date): boolean {
  if (run.phase !== "done" || run.endReason === "failed" || run.settledAt || !run.endedAt) return false;
  return (now.getTime() - new Date(run.endedAt).getTime()) / 1000 < SETTLE_CAP_SECONDS + SETTLING_GUARD_SECONDS;
}

/** Record to wire reply: drops internal fields and user-free metadata (7.2, 7.3, 10.3). */
export function toRunReply(run: RunRecord, now: Date): RunReply {
  const reply: RunReply = {
    runId: run.sk,
    scenarioId: run.scenarioId,
    phase: run.phase,
    endReason: run.phase === "done" ? (run.endReason ?? null) : null,
    phaseStartedAt: { ...run.phaseStartedAt },
    endRequested: run.endRequestedAt ?? null,
    latestFaultEnd: latestFaultEnd(run),
    pageAlarmArn: run.pageAlarmArn,
    settling: isSettling(run, now),
  };
  if (run.failure) reply.failure = run.failure;
  return reply;
}
