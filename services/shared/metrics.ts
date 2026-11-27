// Review metrics of one incident timeline and their averages.
// Spec: control-room-ui design "Read API", "Review metrics" and "Metrics store decision" (5.2 to 5.6).
import type { TimelineEvent } from "../engine/timeline.js";
import type { AckChannel, Tier } from "../engine/table.js";

/** Metrics of one closed incident. `null` means "not available" (no ack, or no opened/closed event). */
export interface IncidentMetrics {
  /** First `acked` `at` minus `opened` `sourceOccurredAt`, in ms. */
  readonly mttaMs: number | null;
  /** `closed` `sourceOccurredAt` minus `opened` `sourceOccurredAt`, in ms. */
  readonly mttrMs: number | null;
  /** Number of `escalated` events. */
  readonly escalations: number;
  /** Channel of the first `acked` event. */
  readonly channel: AckChannel | null;
  /** Tier of the first `acked` event. */
  readonly tier: Tier | null;
}

export interface MetricsAverages {
  /** Average over incidents that have an MTTA; `null` when none has one. */
  readonly mttaMs: number | null;
  /** Average over all returned incidents that have an MTTR; `null` when none has one. */
  readonly mttrMs: number | null;
}

function parseMs(value: string | undefined): number | null {
  if (value === undefined) return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

/** Pure function of the timeline; event order in the input does not matter. */
export function computeMetrics(timeline: readonly TimelineEvent[]): IncidentMetrics {
  const bySeq = [...timeline].sort((a, b) => a.seq - b.seq);

  let openedMs: number | null = null;
  let closedMs: number | null = null;
  let firstAck: Extract<TimelineEvent, { type: "acked" }> | null = null;
  let escalations = 0;

  for (const event of bySeq) {
    switch (event.type) {
      case "opened":
        openedMs ??= parseMs(event.sourceOccurredAt);
        break;
      case "closed":
        closedMs ??= parseMs(event.sourceOccurredAt);
        break;
      case "acked":
        firstAck ??= event;
        break;
      case "escalated":
        escalations += 1;
        break;
      default:
        break;
    }
  }

  const ackMs = firstAck ? parseMs(firstAck.at) : null;
  return {
    mttaMs: openedMs !== null && ackMs !== null ? ackMs - openedMs : null,
    mttrMs: openedMs !== null && closedMs !== null ? closedMs - openedMs : null,
    escalations,
    channel: firstAck ? firstAck.channel : null,
    tier: firstAck ? firstAck.tier : null,
  };
}

function average(values: readonly (number | null)[]): number | null {
  const present = values.filter((v): v is number => v !== null);
  if (present.length === 0) return null;
  return present.reduce((sum, v) => sum + v, 0) / present.length;
}

/** Average MTTA skips absent values; average MTTR covers the returned page (5.6). */
export function averageMetrics(items: readonly IncidentMetrics[]): MetricsAverages {
  return {
    mttaMs: average(items.map((m) => m.mttaMs)),
    mttrMs: average(items.map((m) => m.mttrMs)),
  };
}
