// Feature: voice-operator, Flow_Lambda call attributes
// **Validates: Requirements 5.1, 5.4**
import { describe, expect, it } from "vitest";
import { createFlowAckHandler, type AckFetch } from "../../operator-flow-ack/handler.js";
import { createFakeClock } from "../support/fake-clock.js";

function setup() {
  const clock = createFakeClock(0);
  let fetches = 0;
  let signs = 0;
  let body = "";
  const fetchImpl: AckFetch = async (_url, init) => {
    fetches++;
    body = init.body;
    return { status: 200, text: async () => JSON.stringify({ result: "acked" }) };
  };
  const handler = createFlowAckHandler({
    ackUrl: "https://ack.example.test/ack",
    signer: async () => {
      signs++;
      return {};
    },
    fetchImpl,
    clock,
  });
  return { handler, fetches: () => fetches, signs: () => signs, body: () => body };
}

const event = (parameters: unknown) => ({ Details: { Parameters: parameters } });

const bad: Array<[string, unknown]> = [
  ["null event", null],
  ["undefined event", undefined],
  ["empty event", {}],
  ["Details without Parameters", { Details: {} }],
  ["Parameters null", event(null)],
  ["Parameters a string", event("x")],
  [
    "values only in ContactData.Attributes",
    { Details: { ContactData: { Attributes: { incidentId: "inc-1", tier: "1" } } } },
  ],
  ["incidentId absent", event({ tier: "1" })],
  ["tier absent", event({ incidentId: "inc-1" })],
  ["incidentId empty", event({ incidentId: "", tier: "1" })],
  ["incidentId not a string", event({ incidentId: 5, tier: "1" })],
  ["incidentId with space", event({ incidentId: "inc 1", tier: "1" })],
  ["incidentId with slash", event({ incidentId: "a/b", tier: "1" })],
  ["incidentId over 80 chars", event({ incidentId: "a".repeat(81), tier: "1" })],
  ["tier 3", event({ incidentId: "inc-1", tier: "3" })],
  ["tier 0", event({ incidentId: "inc-1", tier: "0" })],
  ["tier empty", event({ incidentId: "inc-1", tier: "" })],
  ["tier as number", event({ incidentId: "inc-1", tier: 1 })],
  ["tier non-numeric", event({ incidentId: "inc-1", tier: "one" })],
];

describe("Flow_Lambda call attributes", () => {
  it.each(bad)("returns failed and does not call the Ack_API: %s", async (_name, ev) => {
    const s = setup();
    await expect(s.handler(ev)).resolves.toEqual({ result: "failed" });
    expect(s.fetches()).toBe(0);
    expect(s.signs()).toBe(0);
  });

  it.each([
    ["1", 1],
    ["2", 2],
  ])("posts tier %s as the Tier_Hint with channel phone for valid attributes", async (tier, hint) => {
    const s = setup();
    await expect(s.handler(event({ incidentId: "inc_1-A", tier }))).resolves.toEqual({ result: "acked" });
    expect(s.fetches()).toBe(1);
    expect(JSON.parse(s.body())).toEqual({ incidentId: "inc_1-A", channel: "phone", tier: hint });
  });
});
