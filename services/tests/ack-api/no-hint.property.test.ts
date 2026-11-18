// Feature: voice-operator, Property 13: a request with no hint gets the answer and writes it got before the hint existed
// **Validates: Requirements 6.7**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { incidentKey, rosterEntryKey, type AckChannel } from "../../engine/table";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { recordAck, type AckDeps, type AckResult } from "../../ack-api/ack";

const ID = "inc-p13";
const channelArb = fc.constantFrom<AckChannel>("web", "phone");

interface State {
  readonly exists: boolean;
  readonly status: "open" | "closed";
  readonly stage: "tier1" | "tier2" | "exhausted" | "none";
  readonly hasToken: boolean;
  readonly priorAck: AckChannel | undefined;
  readonly rosterTier1: boolean;
  readonly rosterTier2: boolean;
}

const stateArb: fc.Arbitrary<State> = fc.record({
  exists: fc.boolean(),
  status: fc.constantFrom("open", "closed"),
  stage: fc.constantFrom("tier1", "tier2", "exhausted", "none"),
  hasToken: fc.boolean(),
  priorAck: fc.option(channelArb, { nil: undefined }),
  rosterTier1: fc.boolean(),
  rosterTier2: fc.boolean(),
});

function build(state: State) {
  const table = new MemoryTable();
  if (state.rosterTier1) {
    table.put({ ...rosterEntryKey(1), name: "Ada", role: "primary", tier: 1, phoneParameterName: "/p/1" });
  }
  if (state.rosterTier2) {
    table.put({ ...rosterEntryKey(2), name: "Bo", role: "secondary", tier: 2, phoneParameterName: "/p/2" });
  }
  if (state.exists) {
    table.put({
      ...incidentKey(ID),
      status: state.status,
      level: 2,
      ...(state.stage === "none" ? {} : { tierStage: state.stage }),
      seqCounter: 3,
      started: true,
      ...(state.hasToken ? { waitToken: "tok" } : {}),
      ...(state.priorAck === undefined
        ? {}
        : { ack: { tier: 1, name: "Ada", role: "primary", channel: state.priorAck } }),
    });
  }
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
  return { table, sent, deps };
}

/** The M3 answer, stated from the state alone (escalation-engine 5.1 to 5.7). */
function expectedAnswer(s: State, channel: AckChannel): AckResult {
  if (!s.exists) return { result: "not_found" };
  if (s.priorAck !== undefined) return { result: "already_acked", tier: 1, channel: s.priorAck };
  if (s.status !== "open") return { result: "not_waiting" };
  const live = (s.stage === "tier1" || s.stage === "tier2") && s.hasToken;
  if (!live && s.stage !== "exhausted") return { result: "not_waiting" };
  const tier = s.stage === "tier1" ? 1 : 2;
  const hasEntry = tier === 1 ? s.rosterTier1 : s.rosterTier2;
  if (!hasEntry) return { result: "not_waiting" };
  return { result: "acked", tier, channel };
}

describe("Feature: voice-operator, Property 13", () => {
  it("no hint answers and writes as M3 did, and omitting the hint equals passing undefined", async () => {
    await fc.assert(
      fc.asyncProperty(stateArb, channelArb, async (state, channel) => {
        const a = build(state);
        const b = build(state);
        const before = a.table.scan();

        const omitted = await recordAck(a.deps, ID, channel);
        const explicit = await recordAck(b.deps, ID, channel, undefined);
        const expected = expectedAnswer(state, channel);

        expect(omitted).toEqual(expected);
        expect(explicit).toEqual(omitted);
        expect(b.table.scan()).toEqual(a.table.scan());
        expect(b.sent).toEqual(a.sent);

        if (omitted.result !== "acked") {
          expect(a.table.scan()).toEqual(before);
          expect(a.sent).toHaveLength(0);
          return;
        }
        const incident = a.table.get(incidentKey(ID)) as Record<string, unknown>;
        expect(incident["seqCounter"]).toBe(4);
        expect((incident["ack"] as { tier: number; channel: string }).tier).toBe(omitted.tier);
        expect((incident["ack"] as { tier: number; channel: string }).channel).toBe(channel);
        expect(a.table.query(ID, "E#")).toHaveLength(1);
        expect(a.sent).toEqual(state.stage === "exhausted" ? [] : ["tok"]);
      }),
      { numRuns: 200 },
    );
  });
});
