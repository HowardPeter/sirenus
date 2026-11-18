// Feature: voice-operator, Property 12: Answers follow the decision order; not_found and already_acked win over any hint
// **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.8**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { incidentKey, rosterEntryKey, type AckChannel } from "../../engine/table";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { recordAck, type AckDeps, type AckResult, type TierHint } from "../../ack-api/ack";

const ID = "inc-p12";
const RUNS = 150;

const hintArb = fc.constantFrom<TierHint | undefined>(undefined, 1, 2, "invalid");
const channelArb = fc.constantFrom<AckChannel>("web", "phone");
const stateArb = fc.record({
  exists: fc.boolean(),
  acked: fc.boolean(),
  ackTier: fc.constantFrom<1 | 2>(1, 2),
  ackChannel: channelArb,
  status: fc.constantFrom("open", "closed"),
  stage: fc.constantFrom("tier1", "tier2", "exhausted"),
  hasToken: fc.boolean(),
});

describe("Property 12: hint decision order", () => {
  it("Feature: voice-operator, Property 12 - answers follow the decision order", async () => {
    await fc.assert(
      fc.asyncProperty(stateArb, hintArb, channelArb, async (s, hint, channel) => {
        const table = new MemoryTable();
        const deps: AckDeps = {
          store: asyncStore(table),
          tasks: { async sendTaskSuccess() {} },
          now: () => new Date("2026-01-01T00:00:00.000Z"),
          sleep: async () => {},
        };
        table.put({ ...rosterEntryKey(1), name: "Ada", role: "primary", tier: 1, phoneParameterName: "/p/1" });
        table.put({ ...rosterEntryKey(2), name: "Bo", role: "secondary", tier: 2, phoneParameterName: "/p/2" });
        if (s.exists) {
          table.put({
            ...incidentKey(ID),
            status: s.status,
            level: 2,
            tierStage: s.stage,
            seqCounter: 3,
            started: true,
            ...(s.hasToken ? { waitToken: "tok" } : {}),
            ...(s.acked ? { ack: { tier: s.ackTier, name: "X", role: "r", channel: s.ackChannel } } : {}),
          });
        }

        const live =
          s.status === "open" && (s.stage === "exhausted" || s.hasToken) ? (s.stage === "tier1" ? 1 : 2) : undefined;

        let expected: AckResult;
        if (!s.exists) expected = { result: "not_found" };
        else if (s.acked) expected = { result: "already_acked", tier: s.ackTier, channel: s.ackChannel };
        else if (hint === "invalid") expected = { result: "bad_request" };
        else if (live === undefined) expected = { result: "not_waiting" };
        else if (hint !== undefined && hint !== live) expected = { result: "not_waiting" };
        else expected = { result: "acked", tier: live, channel };

        const before = table.writes;
        const actual = await recordAck(deps, ID, channel, hint);
        expect(actual).toEqual(expected);
        if (expected.result !== "acked") expect(table.writes).toBe(before);
      }),
      { numRuns: RUNS },
    );
  });
});
