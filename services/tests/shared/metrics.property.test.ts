// Feature: control-room-ui, Property 1: MTTA, MTTR, escalations, channel and tier follow the definitions; no MTTA without an ack; averages skip absent MTTA
// **Validates: Requirements 5.2, 5.3, 5.4, 5.5, 5.6**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { TimelineEvent } from "../../engine/timeline.js";
import { averageMetrics, computeMetrics, type IncidentMetrics } from "../../shared/metrics.js";

const INCIDENT_ID = "inc-1";
const BASE_MS = Date.UTC(2026, 0, 1);
const iso = (ms: number): string => new Date(ms).toISOString();

type Middle =
  | { readonly kind: "ack"; readonly tier: 1 | 2; readonly channel: "web" | "phone"; readonly atOffset: number }
  | { readonly kind: "escalated"; readonly tier: 1 | 2 }
  | { readonly kind: "light_set"; readonly level: 0 | 1 | 2 | 3 }
  | { readonly kind: "call_requested"; readonly tier: 1 | 2 };

const middleArb: fc.Arbitrary<Middle> = fc.oneof(
  fc.record({
    kind: fc.constant("ack" as const),
    tier: fc.constantFrom(1 as const, 2 as const),
    channel: fc.constantFrom("web" as const, "phone" as const),
    atOffset: fc.integer({ min: 0, max: 3_600_000 }),
  }),
  fc.record({ kind: fc.constant("escalated" as const), tier: fc.constantFrom(1 as const, 2 as const) }),
  fc.record({ kind: fc.constant("light_set" as const), level: fc.constantFrom(0 as const, 1 as const, 2 as const, 3 as const) }),
  fc.record({ kind: fc.constant("call_requested" as const), tier: fc.constantFrom(1 as const, 2 as const) }),
);

interface Scenario {
  readonly timeline: TimelineEvent[]; // in seq order
  readonly mtta: number | null;
  readonly mttr: number | null;
  readonly escalations: number;
  readonly channel: "web" | "phone" | null;
  readonly tier: 1 | 2 | null;
}

const scenarioArb: fc.Arbitrary<Scenario> = fc
  .record({
    openedOffset: fc.integer({ min: 0, max: 1_000_000 }),
    middles: fc.array(middleArb, { maxLength: 12 }),
    closedAfter: fc.option(fc.integer({ min: 0, max: 7_200_000 }), { nil: null }),
  })
  .map(({ openedOffset, middles, closedAfter }) => {
    const openedMs = BASE_MS + openedOffset;
    const timeline: TimelineEvent[] = [];
    let seq = 1;
    const base = { incidentId: INCIDENT_ID };
    timeline.push({ ...base, seq: seq++, at: iso(openedMs), type: "opened", sourceOccurredAt: iso(openedMs) });
    let firstAck: Extract<Middle, { kind: "ack" }> | null = null;
    let escalations = 0;
    for (const m of middles) {
      const at = iso(openedMs);
      if (m.kind === "ack") {
        firstAck ??= m;
        timeline.push({
          ...base, seq: seq++, type: "acked", at: iso(openedMs + m.atOffset),
          tier: m.tier, name: "n", role: "r", channel: m.channel,
        });
      } else if (m.kind === "escalated") {
        escalations += 1;
        timeline.push({ ...base, seq: seq++, at, type: "escalated", tier: m.tier });
      } else if (m.kind === "light_set") {
        timeline.push({ ...base, seq: seq++, at, type: "light_set", lightLevel: m.level });
      } else {
        timeline.push({ ...base, seq: seq++, at, type: "call_requested", tier: m.tier, name: "n", role: "r" });
      }
    }
    if (closedAfter !== null) {
      const closedMs = openedMs + closedAfter;
      timeline.push({ ...base, seq: seq++, at: iso(closedMs), type: "closed", sourceOccurredAt: iso(closedMs) });
    }
    return {
      timeline,
      mtta: firstAck ? firstAck.atOffset : null,
      mttr: closedAfter,
      escalations,
      channel: firstAck ? firstAck.channel : null,
      tier: firstAck ? firstAck.tier : null,
    };
  });

describe("Property 1: review metrics follow the definitions", () => {
  it("MTTA, MTTR, escalations, channel and tier match the definitions, in any input order", () => {
    fc.assert(
      fc.property(scenarioArb, fc.integer(), (s, salt) => {
        // Deterministic shuffle: the result must not depend on input order.
        const key = (e: TimelineEvent): number => Math.abs((e.seq * 7919 + salt) % 101);
        const shuffled = [...s.timeline].sort((a, b) => key(a) - key(b) || a.seq - b.seq);
        const m = computeMetrics(shuffled);
        expect(m.mttaMs).toBe(s.mtta);
        expect(m.mttrMs).toBe(s.mttr);
        expect(m.escalations).toBe(s.escalations);
        expect(m.channel).toBe(s.channel);
        expect(m.tier).toBe(s.tier);
      }),
      { numRuns: 100 },
    );
  });

  it("gives no MTTA, channel or tier when the timeline has no acked event", () => {
    fc.assert(
      fc.property(scenarioArb, (s) => {
        const noAck = s.timeline.filter((e) => e.type !== "acked");
        const m = computeMetrics(noAck);
        expect(m.mttaMs).toBeNull();
        expect(m.channel).toBeNull();
        expect(m.tier).toBeNull();
      }),
      { numRuns: 100 },
    );
  });

  it("averages MTTA over present values only and MTTR over all returned incidents that have one", () => {
    fc.assert(
      fc.property(fc.array(scenarioArb, { maxLength: 10 }), (scenarios) => {
        const items: IncidentMetrics[] = scenarios.map((s) => computeMetrics(s.timeline));
        const avg = averageMetrics(items);
        const mtta = items.flatMap((i) => (i.mttaMs === null ? [] : [i.mttaMs]));
        const mttr = items.flatMap((i) => (i.mttrMs === null ? [] : [i.mttrMs]));
        const mean = (xs: number[]): number | null => (xs.length === 0 ? null : xs.reduce((a, b) => a + b, 0) / xs.length);
        expect(avg.mttaMs).toBe(mean(mtta));
        expect(avg.mttrMs).toBe(mean(mttr));
      }),
      { numRuns: 100 },
    );
  });
});
