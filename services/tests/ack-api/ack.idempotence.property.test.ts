// Feature: escalation-engine, Property 7: Ack idempotence
// **Validates: Requirements 5.4, 5.7**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { incidentKey, rosterEntryKey, type AckChannel } from "../../engine/table";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { recordAck, type AckDeps } from "../../ack-api/ack";

const ID = "inc-p7";
const RUNS = 150;
const channelArb = fc.constantFrom<AckChannel>("web", "phone");
const stageArb = fc.constantFrom("tier1", "tier2", "exhausted");

describe("Property 7: Ack idempotence", () => {
  it("Feature: escalation-engine, Property 7 - later acks answer already_acked and write nothing", async () => {
    await fc.assert(
      fc.asyncProperty(
        stageArb,
        channelArb,
        fc.array(channelArb, { minLength: 1, maxLength: 6 }),
        fc.boolean(),
        async (stage, firstChannel, laterChannels, closeBetween) => {
          const table = new MemoryTable();
          const sent: string[] = [];
          const deps: AckDeps = {
            store: asyncStore(table),
            tasks: {
              async sendTaskSuccess(token) {
                sent.push(token);
              },
            },
            now: () => new Date("2026-01-01T00:00:00.000Z"),
            sleep: async () => {},
          };
          table.put({ ...rosterEntryKey(1), name: "Ada", role: "primary", tier: 1, phoneParameterName: "/p/1" });
          table.put({ ...rosterEntryKey(2), name: "Bo", role: "secondary", tier: 2, phoneParameterName: "/p/2" });
          table.put({
            ...incidentKey(ID),
            status: "open",
            level: stage === "tier1" ? 2 : 3,
            tierStage: stage,
            seqCounter: 3,
            started: true,
            ...(stage === "exhausted" ? {} : { waitToken: "tok" }),
          });

          const expectedTier = stage === "tier1" ? 1 : 2;
          const first = await recordAck(deps, ID, firstChannel);
          expect(first).toEqual({ result: "acked", tier: expectedTier, channel: firstChannel });

          if (closeBetween) table.update({ key: incidentKey(ID), set: { status: "closed" } });

          const events = table.query(ID, "E#");
          const incident = table.get(incidentKey(ID));
          const writes = table.writes;
          const released = sent.length;

          for (const channel of laterChannels) {
            expect(await recordAck(deps, ID, channel)).toEqual({
              result: "already_acked",
              tier: expectedTier,
              channel: firstChannel,
            });
          }

          expect(table.writes).toBe(writes);
          expect(table.query(ID, "E#")).toEqual(events);
          expect(table.get(incidentKey(ID))).toEqual(incident);
          expect(sent).toHaveLength(released);
          expect(released).toBe(stage === "exhausted" ? 0 : 1);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
