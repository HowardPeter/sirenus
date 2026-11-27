// Ack API core, see design.md "Ack API" (5.1 to 5.8). The caller picks the channel; the JWT route forces `web` in handler.ts. One transaction records the ack, then the wait is released.
import { logError, logWarn } from "../shared/log";
import { readRosterEntry } from "../engine/roster";
import { isTransactionCancelled, type Clause, type TableStore, type TxOp } from "../engine/store";
import { incidentKey, type AckChannel, type Tier } from "../engine/table";
import { buildEventItem, buildStepMarker } from "../engine/timeline";

/** The one Step Functions call the Ack API needs. The real client is wrapped by the caller. */
export interface TaskReleaser {
  sendTaskSuccess(taskToken: string, output: string): Promise<void>;
}

export interface AckDeps {
  readonly store: TableStore;
  readonly tasks: TaskReleaser;
  readonly now?: () => Date;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export type AckResult =
  | { readonly result: "acked"; readonly tier: Tier; readonly channel: AckChannel }
  | { readonly result: "already_acked"; readonly tier: Tier; readonly channel: AckChannel }
  | { readonly result: "not_waiting" }
  | { readonly result: "not_found" }
  | { readonly result: "bad_request" };

/** Optional Tier_Hint. "invalid" marks a hint that was present but not the integer 1 or 2 (6.5). */
export type TierHint = Tier | "invalid";

export const ACK_STEP_KEY = "acked";
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_DELAY_MS = 25;

export class AckConflictError extends Error {
  override readonly name = "AckConflictError";
  constructor(readonly attempts: number) {
    super(`Ack still conflicting after ${attempts} attempts`);
  }
}

/** Step Functions answers that mean the wait is already over: counted as released. */
function isFinishedTask(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TaskDoesNotExist" || error.name === "TaskTimedOut" || error.name === "InvalidToken")
  );
}

function asTier(value: unknown): Tier | undefined {
  return value === 1 || value === 2 ? value : undefined;
}

function asChannel(value: unknown): AckChannel | undefined {
  return value === "web" || value === "phone" ? value : undefined;
}

/**
 * Records one ack and releases the live wait. The ack commits first; a failed release is logged and the
 * ack still stands, because the guard Lambdas treat a recorded ack as the winner (5.6).
 */
export async function recordAck(
  deps: AckDeps,
  incidentId: string,
  channel: AckChannel,
  hint?: TierHint,
): Promise<AckResult> {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const incident = await store.getItem(incidentKey(incidentId));
    if (incident === undefined) return { result: "not_found" };

    const first = incident["ack"] as { tier?: unknown; channel?: unknown } | undefined;
    if (first !== undefined) {
      const firstTier = asTier(first.tier);
      const firstChannel = asChannel(first.channel);
      if (firstTier !== undefined && firstChannel !== undefined) {
        return { result: "already_acked", tier: firstTier, channel: firstChannel };
      }
    }
    // An invalid hint loses to not_found and already_acked, and wins over not_waiting (6.5, 6.6, 6.8).
    if (hint === "invalid") return { result: "bad_request" };
    if (incident["status"] !== "open") return { result: "not_waiting" };

    const stage = incident["tierStage"];
    const token = typeof incident["waitToken"] === "string" ? incident["waitToken"] : undefined;
    let tier: Tier;
    let liveToken: string | undefined;
    if (stage === "exhausted") {
      tier = 2;
    } else if ((stage === "tier1" || stage === "tier2") && token !== undefined) {
      tier = stage === "tier1" ? 1 : 2;
      liveToken = token;
    } else {
      return { result: "not_waiting" };
    }

    // The hint is checked against the stage read in this pass; the transaction below conditions on that stage (6.9).
    if (hint !== undefined && hint !== tier) return { result: "not_waiting" };

    const entry = await readRosterEntry(store, tier);
    if (entry === undefined) return { result: "not_waiting" };

    const counter = incident["seqCounter"];
    if (typeof counter !== "number") throw new Error("incident item has no sequence counter");
    const seq = counter + 1;
    const when: Clause[] = [
      { kind: "attrEquals", attr: "status", value: "open" },
      { kind: "attrEquals", attr: "seqCounter", value: counter },
      { kind: "attrEquals", attr: "tierStage", value: stage },
      { kind: "attrNotExists", attr: "ack" },
    ];
    // A live wait must still hold the same token; the exhausted stage has no wait to release.
    if (liveToken !== undefined) when.push({ kind: "attrEquals", attr: "waitToken", value: liveToken });
    const ops: TxOp[] = [
      {
        kind: "update",
        key: incidentKey(incidentId),
        add: { seqCounter: 1 },
        set: { ack: { tier, name: entry.name, role: entry.role, channel } },
        when,
      },
      {
        kind: "put",
        item: buildEventItem(
          incidentId,
          seq,
          { type: "acked", tier, name: entry.name, role: entry.role, channel },
          now(),
        ),
        when: [{ kind: "itemNotExists" }],
      },
      { kind: "put", item: buildStepMarker(incidentId, ACK_STEP_KEY, seq), when: [{ kind: "itemNotExists" }] },
    ];

    try {
      await store.transactWrite(ops);
    } catch (error) {
      if (!isTransactionCancelled(error)) throw error;
      // Lost a race: the next pass re-reads and answers already_acked, not_waiting or retries.
      if (attempt === maxAttempts) throw new AckConflictError(attempt);
      logWarn("timeline_write_retry", { incidentId, step: "ack", attempt });
      await sleep(deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
      continue;
    }

    if (liveToken !== undefined) {
      try {
        await deps.tasks.sendTaskSuccess(liveToken, JSON.stringify({ acked: true, tier, channel }));
      } catch (error) {
        if (!isFinishedTask(error)) {
          logError("engine_step_failed", {
            step: "ack_release",
            incidentId,
            errorName: error instanceof Error ? error.name : "UnknownError",
          });
        }
      }
    }
    return { result: "acked", tier, channel };
  }
  throw new AckConflictError(maxAttempts);
}
