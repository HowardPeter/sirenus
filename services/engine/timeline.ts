// Timeline writer, see design.md "Timeline writer" and "Proposed Timeline_Event shape" (7.1 to 7.7).
import { isTransactionCancelled, type StoreItem, type TableStore, type TxOp } from "./store.js";
import {
  incidentKey,
  stepMarkerKey,
  timelineEventKey,
  type AckChannel,
  type Tier,
} from "./table.js";

/** Type-specific fields per event type. `incidentId`, `seq`, `type` and `at` are added by the writer. */
export type TimelineEventBody =
  | { readonly type: "opened"; readonly sourceOccurredAt: string }
  | { readonly type: "light_set"; readonly lightLevel: 0 | 1 | 2 | 3 }
  | { readonly type: "call_requested"; readonly tier: Tier; readonly name: string; readonly role: string }
  | {
      readonly type: "acked";
      readonly tier: Tier;
      readonly name: string;
      readonly role: string;
      readonly channel: AckChannel;
    }
  | { readonly type: "escalated"; readonly tier: Tier }
  | { readonly type: "unacknowledged"; readonly tier: Tier }
  | { readonly type: "closed"; readonly sourceOccurredAt: string };

export type TimelineEvent = TimelineEventBody & {
  readonly incidentId: string;
  readonly seq: number;
  readonly at: string;
};

export type TimelineWriteResult =
  | { readonly outcome: "written"; readonly seq: number }
  /** The step marker already existed; nothing was written (7.7). */
  | { readonly outcome: "duplicate"; readonly seq: number }
  /** The incident is missing or not open; nothing was written (6.2). */
  | { readonly outcome: "not_open" };

export interface TimelineWriterOptions {
  /** Total attempts including the first. */
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly now?: () => Date;
  /** Called after each cancelled attempt that will be retried (for the `timeline_write_retry` log). */
  readonly onRetry?: (attempt: number) => void;
}

export const DEFAULT_MAX_ATTEMPTS = 5;
export const DEFAULT_RETRY_DELAY_MS = 25;

export class TimelineWriteError extends Error {
  override readonly name = "TimelineWriteError";
  constructor(readonly attempts: number) {
    super(`Timeline write still conflicting after ${attempts} attempts`);
  }
}

/** Builds the event item. Reused by the transactions that write events together with other items. */
export function buildEventItem(
  incidentId: string,
  seq: number,
  body: TimelineEventBody,
  at: Date,
): StoreItem {
  return { ...timelineEventKey(incidentId, seq), incidentId, seq, at: at.toISOString(), ...body };
}

export function buildStepMarker(incidentId: string, stepKey: string, seq: number): StoreItem {
  return { ...stepMarkerKey(incidentId, stepKey), seq };
}

/**
 * Appends one event. One transaction advances the counter (only from the value just read, only while the
 * incident is open), puts the event item and puts the step marker. A cancelled transaction consumed nothing,
 * so it is re-read and retried with a fixed delay, a bounded number of times. A marker that already exists
 * means this step was written before: its sequence number is returned and nothing is written.
 */
export async function writeTimelineEvent(
  store: TableStore,
  incidentId: string,
  stepKey: string,
  body: TimelineEventBody,
  options: TimelineWriterOptions = {},
): Promise<TimelineWriteResult> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const delayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = options.now ?? (() => new Date());

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const marker = await store.getItem(stepMarkerKey(incidentId, stepKey));
    if (marker !== undefined && typeof marker["seq"] === "number") {
      return { outcome: "duplicate", seq: marker["seq"] };
    }
    const incident = await store.getItem(incidentKey(incidentId));
    if (incident === undefined || incident["status"] !== "open") return { outcome: "not_open" };
    const counter = incident["seqCounter"];
    if (typeof counter !== "number") throw new Error("incident item has no sequence counter");
    const seq = counter + 1;

    const ops: TxOp[] = [
      {
        kind: "update",
        key: incidentKey(incidentId),
        add: { seqCounter: 1 },
        // A light_set records the level the beacon must show, in the same transaction as the event.
        ...(body.type === "light_set" ? { set: { lightLevel: body.lightLevel } } : {}),
        when: [
          { kind: "attrEquals", attr: "status", value: "open" },
          { kind: "attrEquals", attr: "seqCounter", value: counter },
        ],
      },
      { kind: "put", item: buildEventItem(incidentId, seq, body, now()), when: [{ kind: "itemNotExists" }] },
      { kind: "put", item: buildStepMarker(incidentId, stepKey, seq), when: [{ kind: "itemNotExists" }] },
    ];
    try {
      await store.transactWrite(ops);
      return { outcome: "written", seq };
    } catch (error) {
      if (!isTransactionCancelled(error)) throw error;
      if (attempt === maxAttempts) throw new TimelineWriteError(attempt);
      options.onRetry?.(attempt);
      await sleep(delayMs);
    }
  }
  throw new TimelineWriteError(maxAttempts);
}
