// Feature: beacon-firmware, Property 3: the retained message converges to the incident id and the Current_State level
// **Validates: Requirements 1.8, 1.9**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { publishCurrentState } from "../../engine/light-publish";
import { incidentKey } from "../../engine/table";
import { createFakeClock } from "../support/fake-clock";
import { createFakeIot, createFakeLightReader } from "../support/fake-iot";
import { MemoryTable } from "../support/memory-table";

const TOPIC = "test/beacon/signal";
const ENV = { IOT_DATA_ENDPOINT: "iot.test.invalid", SIGNAL_TOPIC: TOPIC };

type Level = 0 | 1 | 2 | 3;
type Op = { kind: "light_set"; level: Level } | { kind: "ack" } | { kind: "close" };

const levelArb = fc.constantFrom<Level>(0, 1, 2, 3);
const opArb: fc.Arbitrary<Op> = fc.oneof(
  levelArb.map((level): Op => ({ kind: "light_set", level })),
  fc.constant<Op>({ kind: "ack" }),
  fc.constant<Op>({ kind: "close" }),
);
const batchArb = fc.array(opArb, { minLength: 1, maxLength: 3 });

/** A batch of state changes committed at one hook point of a publisher call. */
const slotArb = fc.record({
  hook: fc.constantFrom("publish", "read"),
  nth: fc.integer({ min: 1, max: 3 }),
  ops: batchArb,
});

// At most two competing batches per call keeps the call inside its 3 publishes, so the interleaving ends quiet.
const callArb = fc.record({
  slots: fc.array(slotArb, { maxLength: 2 }),
  before: fc.array(opArb, { maxLength: 3 }),
});

function apply(table: MemoryTable, id: string, ops: readonly Op[]): void {
  for (const op of ops) {
    const key = incidentKey(id);
    if (op.kind === "light_set") table.update({ key, set: { lightLevel: op.level }, add: { seqCounter: 1 } });
    else if (op.kind === "ack") table.update({ key, add: { seqCounter: 1 } });
    else table.update({ key, set: { status: "closed" }, add: { seqCounter: 1 } });
  }
}

describe("Feature: beacon-firmware, Property 3: retained message converges", () => {
  it("holds the incident id and the Current_State level for any interleaving, late level 3 after close included", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[a-z0-9-]{4,20}$/),
        levelArb,
        fc.array(callArb, { minLength: 1, maxLength: 3 }),
        // A close followed by a late level 3, whatever acks came between.
        fc.boolean(),
        async (id, initialLevel, calls, lateLevel3) => {
          const clock = createFakeClock(1_700_000_000_000);
          const table = new MemoryTable();
          table.put({ ...incidentKey(id), status: "open", lightLevel: initialLevel, seqCounter: 1 });
          const iot = createFakeIot({ clock });
          const reader = createFakeLightReader(table, { clock });

          for (const call of calls) {
            apply(table, id, call.before);
            const publishBase = iot.published.length;
            const readBase = reader.reads;
            const batches = new Map<string, readonly Op[]>();
            for (const s of call.slots) {
              const key = `${s.hook}:${s.nth}`;
              if (!batches.has(key)) batches.set(key, s.ops);
            }
            iot.setBeforePublishHook((index) => {
              const ops = batches.get(`publish:${index - publishBase}`);
              if (ops !== undefined) apply(table, id, ops);
            });
            reader.setBeforeReadHook((index) => {
              const ops = batches.get(`read:${index - readBase}`);
              if (ops !== undefined) apply(table, id, ops);
            });
            await publishCurrentState(id, { env: ENV, reader, port: iot, now: clock.now });
          }

          // Final call ends quiet; optionally a late level 3 lands after a close before it.
          iot.setBeforePublishHook(undefined);
          reader.setBeforeReadHook(undefined);
          if (lateLevel3) apply(table, id, [{ kind: "close" }, { kind: "ack" }, { kind: "light_set", level: 3 }]);
          await publishCurrentState(id, { env: ENV, reader, port: iot, now: clock.now });

          const item = table.get(incidentKey(id));
          const expected = item?.["status"] === "closed" ? 0 : item?.["lightLevel"];
          const retained = iot.retainedJson(TOPIC) as { incidentId?: string; level?: number } | undefined;
          expect(retained?.incidentId).toBe(id);
          expect(retained?.level).toBe(expected);
        },
      ),
      { numRuns: 200 },
    );
  });
});
