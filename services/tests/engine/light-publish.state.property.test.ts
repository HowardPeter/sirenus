// Feature: beacon-firmware, Property 1: Published state is the table state
// **Validates: Requirements 1.1, 1.2**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { publishCurrentState } from "../../engine/light-publish.js";
import { incidentKey } from "../../engine/table.js";
import { createFakeClock } from "../support/fake-clock";
import { createFakeIot, createFakeLightReader } from "../support/fake-iot";
import { MemoryTable } from "../support/memory-table";

const ID = "inc-state";
const TOPIC = "test/signal/topic";
const ENV = { IOT_DATA_ENDPOINT: "iot.test.invalid", SIGNAL_TOPIC: TOPIC };

const levelArb = fc.constantFrom(0, 1, 2, 3);
const itemArb = fc.oneof(
  fc.record({ status: fc.constant("open" as const), lightLevel: levelArb, seqCounter: fc.integer({ min: 1, max: 100_000 }) }),
  fc.record({
    status: fc.constant("closed" as const),
    lightLevel: fc.option(levelArb, { nil: undefined }),
    seqCounter: fc.integer({ min: 1, max: 100_000 }),
  }),
);

describe("Feature: beacon-firmware, Property 1", () => {
  it("published level and seq equal the table state, never the requested level", async () => {
    await fc.assert(
      fc.asyncProperty(itemArb, levelArb, async (state, requestedLevel) => {
        const clock = createFakeClock(Date.parse("2026-01-01T00:00:00.000Z"));
        const table = new MemoryTable();
        table.put({
          ...incidentKey(ID),
          status: state.status,
          seqCounter: state.seqCounter,
          ...(state.lightLevel !== undefined && { lightLevel: state.lightLevel }),
        });
        const iot = createFakeIot({ clock });
        const reader = createFakeLightReader(table, { clock });

        // The requested level is not an input of the publisher; the table is the only source (1.2).
        void requestedLevel;
        await publishCurrentState(ID, { env: ENV, reader, port: iot, now: () => clock.now() });

        const expectedLevel = state.status === "closed" ? 0 : state.lightLevel;
        const message = iot.retainedJson(TOPIC) as { level: number; seq: number; incidentId: string } | undefined;
        expect(message).toBeDefined();
        expect(message!.level).toBe(expectedLevel);
        expect(message!.seq).toBe(state.seqCounter);
        expect(message!.incidentId).toBe(ID);
        for (const record of iot.published) {
          const json = record.json as { level: number; seq: number };
          expect(json.level).toBe(expectedLevel);
          expect(json.seq).toBe(state.seqCounter);
        }
      }),
      { numRuns: 100 },
    );
  });
});
