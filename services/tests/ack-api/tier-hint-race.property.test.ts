// Feature: voice-operator, Property 14: Hint race, one outcome
// **Validates: Requirements 6.9**
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { recordAck, type AckResult, type TierHint } from "../../ack-api/ack";
import { markWaitEnded } from "../../mark-wait-ended/guard";
import { notifyCall } from "../../notify-call/handler";
import { incidentKey, rosterEntryKey, timelineEventKey } from "../../engine/table";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";

const ID = "inc-p14";
const now = () => new Date("2026-01-01T00:10:00.000Z");
const sleep = async () => {};
const opts = { now, sleep, maxAttempts: 60 };

let capture: ConsoleCapture;
beforeAll(() => {
  capture = captureConsole();
});
afterAll(() => capture.restore());

/** Yields to the other actors `n` times, which shifts the interleaving. */
async function tick(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

const delay = fc.integer({ min: 0, max: 40 });
const hint = fc.constantFrom<TierHint | undefined>(1, 2, undefined);

const scenarioArb = fc.record({
  acks: fc.array(fc.record({ delay, hint, channel: fc.constantFrom("web" as const, "phone" as const) }), {
    minLength: 1,
    maxLength: 4,
  }),
  waitDelay: delay,
  tier2Delay: delay,
  conflicts: fc.integer({ min: 0, max: 4 }),
  conflictAt: fc.integer({ min: 0, max: 30 }),
});

function seed(table: MemoryTable): void {
  table.put({
    ...incidentKey(ID),
    status: "open",
    level: 2,
    tierStage: "tier1",
    seqCounter: 3,
    started: true,
    waitToken: "tok-1",
  });
  ["opened", "light_set", "call_requested"].forEach((type, i) =>
    table.put({ ...timelineEventKey(ID, i + 1), incidentId: ID, seq: i + 1, type, at: "t0" }),
  );
  table.put({ ...rosterEntryKey(1), name: "Ada", role: "primary", tier: 1, phoneParameterName: "/p/1" });
  table.put({ ...rosterEntryKey(2), name: "Bo", role: "secondary", tier: 2, phoneParameterName: "/p/2" });
}

describe("Feature: voice-operator, Property 14: hint race, one outcome", () => {
  it("an ack racing the end of a Tier_Wait gives one outcome, and a hint of 1 is never recorded after escalated", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        const table = new MemoryTable();
        seed(table);
        const store = asyncStore(table);
        const released: string[] = [];
        const results: { hint: TierHint | undefined; result: AckResult }[] = [];

        const ackActors = s.acks.map(async (a) => {
          await tick(a.delay);
          const result = await recordAck(
            { store, tasks: { sendTaskSuccess: async (t) => void released.push(t) }, ...opts },
            ID,
            a.channel,
            a.hint,
          );
          results.push({ hint: a.hint, result });
        });
        const workflow = (async () => {
          await tick(s.waitDelay);
          if ((await markWaitEnded({ store, ...opts }, { incidentId: ID, tier: 1 })) !== "escalate") return;
          await notifyCall(
            { store, timeline: opts, failures: { sendTaskFailure: async () => {} } },
            { incidentId: ID, tier: 2, taskToken: "tok-2" },
          );
          await tick(s.tier2Delay);
          await markWaitEnded({ store, ...opts }, { incidentId: ID, tier: 2 });
        })();

        if (s.conflicts > 0) {
          let calls = 0;
          table.setConflictRule(() => calls++ >= s.conflictAt && calls <= s.conflictAt + s.conflicts);
        }
        const settled = await Promise.allSettled([...ackActors, workflow]);
        table.clearInjection();
        expect(settled.filter((x) => x.status === "rejected")).toEqual([]);

        const events = table.query(ID, "E#");
        const acks = events.filter((e) => e["type"] === "acked");
        const escalated = events.find((e) => e["type"] === "escalated");
        expect(events.map((e) => e["seq"])).toEqual(events.map((_, i) => i + 1));

        // One outcome: at most one ack is recorded, and every other ack gets a non-recording answer.
        expect(acks.length).toBeLessThanOrEqual(1);
        expect(results.filter((r) => r.result.result === "acked")).toHaveLength(acks.length);
        const stored = table.get(incidentKey(ID))!["ack"] as { tier: number } | undefined;
        expect(stored === undefined).toBe(acks.length === 0);

        const ack = acks[0];
        if (ack !== undefined) {
          const winner = results.find((r) => r.result.result === "acked")!;
          // A recorded ack names the tier its hint named.
          if (winner.hint !== undefined) expect(ack["tier"]).toBe(winner.hint);
          expect(ack["tier"]).toBe(stored!.tier);
          if (ack["tier"] === 1) {
            // A tier 1 ack, hinted or not, is never recorded after `escalated`.
            if (escalated !== undefined) expect(ack["seq"] as number).toBeLessThan(escalated["seq"] as number);
          } else {
            expect(escalated).toBeDefined();
            expect(ack["seq"] as number).toBeGreaterThan(escalated!["seq"] as number);
          }
        }
        for (const r of results) {
          if (r.result.result === "acked") expect(r.result.tier).toBe(ack?.["tier"]);
        }
        // The wait is released at most once.
        expect(released.length).toBeLessThanOrEqual(1);
      }),
      { numRuns: 300 },
    );
  });
});
