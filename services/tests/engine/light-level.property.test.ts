// Feature: beacon-firmware, Property 2: lightLevel equals the last committed light_set; an ack leaves it unchanged
// **Validates: Requirements 1.3**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { incidentKey, timelineEventKey } from "../../engine/table.js";
import { writeTimelineEvent, type TimelineEventBody } from "../../engine/timeline.js";

const ID = "inc-light";
const now = () => new Date("2026-01-01T00:00:00.000Z");
const sleep = async () => {};

const stepArb = fc.oneof(
  fc.constantFrom(0, 1, 2, 3).map((lightLevel) => ({
    key: `light:${lightLevel}`,
    body: { type: "light_set", lightLevel } as TimelineEventBody,
  })),
  fc.constantFrom(1, 2).map((tier) => ({
    key: `acked:${tier}`,
    body: { type: "acked", tier, name: "Ada", role: "primary", channel: "phone" } as TimelineEventBody,
  })),
  fc.constantFrom(1, 2).map((tier) => ({
    key: `escalated:${tier}`,
    body: { type: "escalated", tier } as TimelineEventBody,
  })),
);

const opArb = fc.record({
  step: stepArb,
  conflicts: fc.integer({ min: 0, max: 2 }),
  fault: fc.option(fc.constantFrom("before" as const, "after" as const), { nil: undefined }),
});

/** Level of the highest-seq light_set event in the table, or undefined if none. */
function lastLightSet(table: MemoryTable): number | undefined {
  const sets = table.query(ID, "E#").filter((e) => e["type"] === "light_set");
  return sets.length === 0 ? undefined : (sets[sets.length - 1]!["lightLevel"] as number);
}

describe("Feature: beacon-firmware, Property 2", () => {
  it("lightLevel equals the last committed light_set and acks leave it unchanged", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 12 }), async (ops) => {
        const table = new MemoryTable();
        const store = asyncStore(table);
        table.put({ ...incidentKey(ID), status: "open", seqCounter: 1, level: 2, tierStage: "tier1" });
        table.put({ ...timelineEventKey(ID, 1), incidentId: ID, seq: 1, type: "opened", at: "t0" });
        const opts = { now, sleep, maxAttempts: 10 };

        for (const op of ops) {
          const before = table.get(incidentKey(ID))?.["lightLevel"];
          if (op.conflicts > 0) table.conflictNext(op.conflicts);
          if (op.fault) table.failWriteAt(table.writes + 1, op.fault);
          try {
            await writeTimelineEvent(store, ID, op.step.key, op.step.body, opts);
          } catch {
            // A failed write may or may not have committed; the invariant below reads the table.
          }
          table.clearInjection();

          const after = table.get(incidentKey(ID))?.["lightLevel"];
          if (op.step.body.type !== "light_set") expect(after).toBe(before);
          expect(after).toBe(lastLightSet(table));
        }
      }),
      { numRuns: 200 },
    );
  });
});
