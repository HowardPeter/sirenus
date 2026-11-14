// Wait-end guard, see design.md "Workflow" (mark-wait-ended, Tier 1 and Tier 2) (4.2, 4.4, 4.5, 4.8, 5.6, 6.2).
import { logInfo, logWarn } from "../shared/log";
import { isTransactionCancelled, type TableStore, type TxOp } from "../engine/store.js";
import { incidentKey, stepMarkerKey, type Tier } from "../engine/table.js";
import { buildEventItem, buildStepMarker } from "../engine/timeline.js";

export interface WaitEndedInput {
  readonly incidentId: string;
  readonly tier: Tier;
}

/**
 * `acked` and `closed` end the Workflow. `escalate` means "the wait ended without an ack and the outcome
 * event was written": for tier 1 that is `escalated` (the Workflow goes on to tier 2), for tier 2 it is
 * `unacknowledged` (the Workflow ends because no further tier exists, 4.8).
 */
export type WaitEndedResult = "acked" | "closed" | "escalate";

export interface WaitEndedDeps {
  readonly store: TableStore;
  readonly now?: () => Date;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export class WaitEndedConflictError extends Error {
  override readonly name = "WaitEndedConflictError";
  constructor(readonly attempts: number) {
    super(`wait-end write still conflicting after ${attempts} attempts`);
  }
}

/** The incident is open and not acked but at another tier stage; the Workflow input is inconsistent. */
export class WaitEndedStageError extends Error {
  override readonly name = "WaitEndedStageError";
  constructor() {
    super("incident is not at the stage this tier expects");
  }
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_DELAY_MS = 25;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function stepKeyFor(tier: Tier): string {
  return tier === 1 ? "escalated:1" : "unacknowledged:2";
}

/**
 * One guarded write after a Tier_Wait ends. In ONE transaction, only while the incident is open, at the
 * stage of this tier, not acked and with the counter just read: write the outcome event and its step
 * marker, advance the counter and move the stage. A retry that finds the marker writes nothing.
 */
export async function markWaitEnded(deps: WaitEndedDeps, input: WaitEndedInput): Promise<WaitEndedResult> {
  const { store } = deps;
  const { incidentId, tier } = input;
  const now = deps.now ?? (() => new Date());
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const sleep = deps.sleep ?? defaultSleep;
  const stepKey = stepKeyFor(tier);
  const stage = tier === 1 ? "tier1" : "tier2";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    // A marker means an earlier attempt committed; the outcome is the same (7.7).
    const marker = await store.getItem(stepMarkerKey(incidentId, stepKey));
    if (marker !== undefined) return "escalate";

    const incident = await store.getItem(incidentKey(incidentId));
    if (incident === undefined || incident["status"] !== "open") return "closed";
    if (incident["ack"] !== undefined) return "acked";
    if (incident["tierStage"] !== stage) throw new WaitEndedStageError();
    const counter = incident["seqCounter"];
    if (typeof counter !== "number") throw new Error("incident item has no sequence counter");
    const seq = counter + 1;

    const ops: TxOp[] = [
      {
        kind: "update",
        key: incidentKey(incidentId),
        add: { seqCounter: 1 },
        set: tier === 1 ? { level: 3, tierStage: "tier2" } : { tierStage: "exhausted" },
        remove: ["waitToken"],
        when: [
          { kind: "attrEquals", attr: "status", value: "open" },
          { kind: "attrEquals", attr: "tierStage", value: stage },
          { kind: "attrNotExists", attr: "ack" },
          { kind: "attrEquals", attr: "seqCounter", value: counter },
        ],
      },
      {
        kind: "put",
        item: buildEventItem(
          incidentId,
          seq,
          tier === 1 ? { type: "escalated", tier: 1 } : { type: "unacknowledged", tier: 2 },
          now(),
        ),
        when: [{ kind: "itemNotExists" }],
      },
      { kind: "put", item: buildStepMarker(incidentId, stepKey, seq), when: [{ kind: "itemNotExists" }] },
    ];
    try {
      await store.transactWrite(ops);
    } catch (error) {
      if (!isTransactionCancelled(error)) throw error;
      // A concurrent writer won (ack, resolve or a parallel step). The next pass re-reads and decides.
      if (attempt === maxAttempts) throw new WaitEndedConflictError(attempt);
      logWarn("timeline_write_retry", { incidentId, step: stepKey, attempt });
      await sleep(deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
      continue;
    }
    logInfo(tier === 1 ? "incident_escalated" : "incident_unacknowledged", { incidentId });
    return "escalate";
  }
  throw new WaitEndedConflictError(maxAttempts);
}
