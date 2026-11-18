// Call step: shared prefix, then the stub or real fork (voice-operator design "Call_Step").
// The task-token contract of escalation-engine stays.
import { SendTaskFailureCommand, type SFNClient } from "@aws-sdk/client-sfn";
import { logError, logInfo, logWarn } from "../shared/log";
import { startBudget, type Clock } from "../shared/call-budget";
import { runRealCall, type RealCallDeps, type RealCallOutcome } from "./real-call";
import { readRosterEntry } from "../engine/roster";
import { isTransactionCancelled, type TableStore } from "../engine/store";
import { incidentKey, type Tier } from "../engine/table";
import { writeTimelineEvent, type TimelineWriterOptions } from "../engine/timeline";

/**
 * Task input, built by the ASL task-token state (task 6.1):
 *   incidentId  string  the Incident_Id
 *   tier        1 | 2   the tier being called
 *   taskToken   string  the Step Functions task token (`$$.Task.Token`); never logged or returned
 */
export interface NotifyCallInput {
  readonly incidentId: string;
  readonly tier: Tier;
  readonly taskToken: string;
}

/** Named errors sent with SendTaskFailure. The ASL Catch routes them to mark-wait-ended. */
export const NO_ROSTER_ENTRY = "NoRosterEntry";
export const INCIDENT_NOT_OPEN = "IncidentNotOpen";

export type NotifyCallResult =
  | { readonly status: "requested"; readonly seq: number }
  /** Real fork: the incident was acked or moved on before dialling; no call, no failure signal. */
  | { readonly status: "skipped"; readonly seq: number; readonly reason: "acked" | "stage_moved" }
  /** Real fork: SSM or Connect failed; the wait stays live and the timeout decides. */
  | { readonly status: "call_failed"; readonly seq: number; readonly errorCode: string }
  | { readonly status: "failed"; readonly error: typeof NO_ROSTER_ENTRY | typeof INCIDENT_NOT_OPEN };

/** The one Step Functions call this step makes. */
export interface TaskFailureSender {
  sendTaskFailure(taskToken: string, error: string, cause: string): Promise<void>;
}

export function createTaskFailureSender(sfn: SFNClient): TaskFailureSender {
  return {
    async sendTaskFailure(taskToken, error, cause) {
      await sfn.send(new SendTaskFailureCommand({ taskToken, error, cause }));
    },
  };
}

export interface NotifyCallDeps {
  readonly store: TableStore;
  readonly failures: TaskFailureSender;
  readonly timeline?: TimelineWriterOptions;
  /** Environment to read `CALL_MODE` from; defaults to `process.env`. Read on every run. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** SSM and Connect clients of the real fork. */
  readonly real?: RealCallDeps;
  /** Clock of the call budget; defaults to the system clock. */
  readonly clock?: Clock;
}

function logFailedStart(incidentId: string, tier: Tier): RealCallOutcome {
  logError("call_start_failed", { incidentId, tier, errorCode: "UnknownError" });
  return { kind: "failed", errorCode: "UnknownError" };
}

export type CallMode = "stub" | "real";

/**
 * Only the exact strings `stub` and `real` select a mode (requirement 1.1). Anything else, including
 * missing and empty, runs as stub and logs `call_mode_invalid` once with `missing` or `unknown`, never
 * the value (1.3).
 */
export function parseCallMode(raw: string | undefined): CallMode {
  if (raw === "stub" || raw === "real") return raw;
  logWarn("call_mode_invalid", { configured: raw === undefined || raw === "" ? "missing" : "unknown" });
  return "stub";
}

function parseInput(raw: unknown): NotifyCallInput {
  const input = (typeof raw === "object" && raw !== null ? raw : {}) as Partial<NotifyCallInput>;
  const { incidentId, tier, taskToken } = input;
  if (
    typeof incidentId !== "string" ||
    incidentId === "" ||
    (tier !== 1 && tier !== 2) ||
    typeof taskToken !== "string" ||
    taskToken === ""
  ) {
    throw new Error("invalid notify-call input");
  }
  return { incidentId, tier, taskToken };
}

async function fail(
  deps: NotifyCallDeps,
  input: NotifyCallInput,
  error: typeof NO_ROSTER_ENTRY | typeof INCIDENT_NOT_OPEN,
): Promise<NotifyCallResult> {
  await deps.failures.sendTaskFailure(input.taskToken, error, `${error} tier ${input.tier}`);
  return { status: "failed", error };
}

/**
 * Reads the roster entry, writes `call_requested` once per tier, then always stores the current token
 * (a Step Functions retry brings a new one). A missing entry or a closed incident ends the wait through
 * SendTaskFailure with a named error and a normal return; nothing is written in the roster case.
 */
export async function notifyCall(deps: NotifyCallDeps, raw: unknown): Promise<NotifyCallResult> {
  const input = parseInput(raw);
  const { incidentId, tier, taskToken } = input;
  const env = deps.env ?? process.env;
  const mode = parseCallMode(env["CALL_MODE"]);
  // The 5 s deadline counts from the start of the step (design "Retry policy and time budget").
  const budget = startBudget(deps.clock);
  try {
    const entry = await readRosterEntry(deps.store, tier);
    if (entry === undefined) return await fail(deps, input, NO_ROSTER_ENTRY);

    const incident = await deps.store.getItem(incidentKey(incidentId));
    if (incident === undefined || incident["status"] !== "open") {
      return await fail(deps, input, INCIDENT_NOT_OPEN);
    }

    const written = await writeTimelineEvent(
      deps.store,
      incidentId,
      `call_requested:tier${tier}`,
      { type: "call_requested", tier, name: entry.name, role: entry.role },
      deps.timeline,
    );
    if (written.outcome === "not_open") return await fail(deps, input, INCIDENT_NOT_OPEN);

    const attempts = deps.timeline?.maxAttempts ?? 5;
    for (let attempt = 1; ; attempt++) {
      try {
        await deps.store.transactWrite([
          {
            kind: "update",
            key: incidentKey(incidentId),
            set: { waitToken: taskToken },
            when: [
              { kind: "attrEquals", attr: "status", value: "open" },
              { kind: "attrEquals", attr: "tierStage", value: `tier${tier}` },
            ],
          },
        ]);
        break;
      } catch (error) {
        if (!isTransactionCancelled(error)) throw error;
        // A cancellation can be a store conflict, not a failed condition: only a re-read says which.
        const current = await deps.store.getItem(incidentKey(incidentId));
        const stillWaiting = current?.["status"] === "open" && current["tierStage"] === `tier${tier}`;
        if (!stillWaiting) return await fail(deps, input, INCIDENT_NOT_OPEN);
        if (attempt >= attempts) throw error;
      }
    }

    if (mode === "real") {
      // No client wiring means nothing can dial: a failed start, never a guess.
      const outcome: RealCallOutcome = deps.real
        ? await runRealCall(deps.real, {
            store: deps.store,
            incidentId,
            tier,
            seq: written.seq,
            entry,
            prefix: env["SSM_PREFIX"],
            budget,
          })
        : logFailedStart(incidentId, tier);
      if (outcome.kind === "closed") return await fail(deps, input, INCIDENT_NOT_OPEN);
      if (outcome.kind === "skipped") return { status: "skipped", seq: written.seq, reason: outcome.reason };
      if (outcome.kind === "failed") return { status: "call_failed", seq: written.seq, errorCode: outcome.errorCode };
      return { status: "requested", seq: written.seq };
    }

    // Stub fork: the M3 tail, no SSM and no Connect.
    if (written.outcome === "written") {
      logInfo("call_requested_stub", { incidentId, tier, seq: written.seq });
    }
    return { status: "requested", seq: written.seq };
  } catch (error) {
    logError("engine_step_failed", {
      step: "notify_call",
      incidentId,
      errorName: error instanceof Error ? error.name : "UnknownError",
    });
    throw error;
  }
}
