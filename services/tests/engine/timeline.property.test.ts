// Feature: escalation-engine, Property 4: Gapless sequence
// **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.7**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable, type Item } from "../support/memory-table";
import { incidentKey, timelineEventKey } from "../../engine/table.js";
import { writeTimelineEvent, type TimelineEventBody } from "../../engine/timeline.js";

const ID = "inc-p4";
const now = () => new Date("2026-01-01T00:00:00.000Z");
const sleep = async () => {};

/** Fixed pool: a step key always carries the same body, like the real logical events. */
const STEPS: readonly (readonly [string, TimelineEventBody])[] = [
  ["light:2", { type: "light_set", lightLevel: 2 }],
  ["call:1", { type: "call_requested", tier: 1, name: "Ada", role: "primary" }],
  ["escalated:1", { type: "escalated", tier: 1 }],
  ["light:3", { type: "light_set", lightLevel: 3 }],
  ["call:2", { type: "call_requested", tier: 2, name: "Bo", role: "secondary" }],
  ["unacked:2", { type: "unacknowledged", tier: 2 }],
];

const batchArb = fc.record({
  /** Writers that start together and interleave at every await. Repeated indices model retried steps. */
  writers: fc.array(fc.integer({ min: 0, max: STEPS.length - 1 }), { minLength: 1, maxLength: 5 }),
  /** Cancel this many upcoming transactions with a conflict. */
  conflicts: fc.integer({ min: 0, max: 3 }),
  /** Fail the k-th upcoming write call, before or after it commits. */
  fault: fc.option(
    fc.record({ at: fc.integer({ min: 1, max: 6 }), mode: fc.constantFrom("before" as const, "after" as const) }),
    { nil: undefined },
  ),
});

function eventsOf(table: MemoryTable): Item[] {
  return table.query(ID, "E#");
}

describe("Feature: escalation-engine, Property 4: Gapless sequence", () => {
  it("keeps sequence numbers 1..n, one item per step key, and never changes written events", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(batchArb, { minLength: 1, maxLength: 6 }), async (batches) => {
        const table = new MemoryTable();
        const store = asyncStore(table);
        table.put({ ...incidentKey(ID), status: "open", seqCounter: 1, level: 2, tierStage: "tier1" });
        table.put({ ...timelineEventKey(ID, 1), incidentId: ID, seq: 1, type: "opened", at: "t0" });
        const opts = { now, sleep, maxAttempts: 40 };
        const seqByStep = new Map<string, number>();

        const record = (key: string, seq: number) => {
          // 7.7: a step key never yields two different sequence numbers.
          expect(seqByStep.get(key) ?? seq).toBe(seq);
          seqByStep.set(key, seq);
        };

        for (const batch of batches) {
          const before = eventsOf(table);
          if (batch.conflicts > 0) table.conflictNext(batch.conflicts);
          if (batch.fault) table.failWriteAt(table.writes + batch.fault.at, batch.fault.mode);

          const settled = await Promise.allSettled(
            batch.writers.map((i) => writeTimelineEvent(store, ID, STEPS[i]![0], STEPS[i]![1], opts)),
          );
          table.clearInjection();
          settled.forEach((s, n) => {
            if (s.status === "fulfilled" && s.value.outcome !== "not_open") {
              record(STEPS[batch.writers[n]!]![0], s.value.seq);
            }
          });

          // Failed writers are retried, as Lambda/Step Functions would; this must converge.
          for (const [n, s] of settled.entries()) {
            if (s.status === "rejected") {
              const [key, body] = STEPS[batch.writers[n]!]!;
              const retry = await writeTimelineEvent(store, ID, key, body, opts);
              expect(retry.outcome).not.toBe("not_open");
              if (retry.outcome !== "not_open") record(key, retry.seq);
            }
          }

          // 7.1: previously written events are unchanged.
          const after = eventsOf(table);
          expect(after.slice(0, before.length)).toEqual(before);
        }

        // 7.2/7.3/7.4: gapless 1..n in key order, counter agrees, one event and marker per step key.
        const events = eventsOf(table);
        expect(events.map((e) => e["seq"])).toEqual(events.map((_, i) => i + 1));
        expect(events.map((e) => e.sk)).toEqual(events.map((_, i) => timelineEventKey(ID, i + 1).sk));
        expect(table.get(incidentKey(ID))?.["seqCounter"]).toBe(events.length);

        const markers = table.query(ID, "S#");
        const used = new Set(batches.flatMap((b) => b.writers));
        expect(markers).toHaveLength(used.size);
        expect(events).toHaveLength(1 + used.size);
        for (const m of markers) {
          const event = events[(m["seq"] as number) - 1]!;
          const step = STEPS.find(([key]) => m.sk === `S#${key}`)!;
          expect(event).toMatchObject({ incidentId: ID, ...step[1] });
          expect(seqByStep.get(step[0])).toBe(m["seq"]);
        }
      }),
      { numRuns: 200 },
    );
  });
});
