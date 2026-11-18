import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { incidentKey, rosterEntryKey, type Tier } from "../../engine/table";
import { notifyCall, type NotifyCallDeps } from "../../notify-call/handler";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { connectFault, createFakeConnect, type ConnectFault, type FakeConnect } from "../support/fake-connect";
import { createFakeClock } from "../support/fake-clock";
import { createFakeSsm, namedError } from "../support/fake-ssm";
import { MemoryTable } from "../support/memory-table";

// Feature: voice-operator, Property 2: At most one distinct Connect contact per incident and tier under retries and lost answers
// Validates: Requirements 2.2

const NUM_RUNS = 100;
const PREFIX = "/sirenus/dev";
const ID = "inc-1";

type FaultKind = "reject-transient" | "reject-final" | "lose-transient" | "lose-final";

function toFault(kind: FaultKind): ConnectFault {
  switch (kind) {
    case "reject-transient":
      return connectFault.reject(namedError("ThrottlingException"));
    case "reject-final":
      return connectFault.reject(namedError("AccessDeniedException"));
    case "lose-transient":
      return connectFault.loseAnswer(namedError("ServiceUnavailableException"));
    case "lose-final":
      return connectFault.loseAnswer(namedError("InternalFailure"));
  }
}

/** One invocation of the step (a Step Functions retry brings a new token): the faults Connect has for it. */
const invocation = fc.array(
  fc.constantFrom<FaultKind>("reject-transient", "reject-final", "lose-transient", "lose-final"),
  { maxLength: 4 },
);

let logs: ConsoleCapture;
beforeEach(() => {
  logs = captureConsole();
});
afterEach(() => logs.restore());

/** An open incident at the given tier stage with that tier's roster entry, all SSM values, and one fake Connect. */
function setup(tier: Tier, connect: FakeConnect = createFakeConnect()) {
  const table = new MemoryTable();
  table.put({
    ...incidentKey(ID),
    status: "open",
    seqCounter: 1,
    level: 2,
    tierStage: `tier${tier}`,
    started: true,
    summary: "Error budget burning fast",
    occurredAt: new Date().toISOString(),
  });
  const phoneName = `${PREFIX}/oncall/tier${tier}`;
  table.put({
    ...rosterEntryKey(tier),
    name: "Ada",
    role: tier === 1 ? "primary" : "secondary",
    tier,
    phoneParameterName: phoneName,
  });
  const ssm = createFakeSsm({
    values: {
      [phoneName]: "+15550100",
      [`${PREFIX}/connect/instance-id`]: "instance-1",
      [`${PREFIX}/connect/operator-flow-id`]: "flow-1",
      [`${PREFIX}/connect/source-number`]: "+15550101",
      [`${PREFIX}/operator/voice`]: JSON.stringify({ voiceId: "Joanna", engine: "neural" }),
    },
  });
  const clock = createFakeClock();
  const deps: NotifyCallDeps = {
    store: asyncStore(table),
    failures: { async sendTaskFailure() {} },
    timeline: { sleep: async () => {} },
    env: { CALL_MODE: "real", SSM_PREFIX: PREFIX },
    clock,
    real: { ssm, connect: { startOutboundVoiceContact: (input) => connect.startOutboundVoiceContact({ ...input }) } },
  };
  return { deps, connect, clock };
}

/** Runs the step once per entry of `runs`, injecting that entry's faults first. Every run must return normally. */
async function runAll(
  env: ReturnType<typeof setup>,
  tier: Tier,
  runs: readonly (readonly FaultKind[])[],
): Promise<void> {
  for (const [n, faults] of runs.entries()) {
    env.connect.failNext(...faults.map(toFault));
    const settled = await env.clock.settle(notifyCall(env.deps, { incidentId: ID, tier, taskToken: `T${tier}-${n}` }));
    // A failed start is a log line, never a thrown error.
    expect(settled.ok).toBe(true);
  }
}

describe("Property 2: one call per incident and tier", () => {
  it("repeated runs with rejected requests and lost answers never create a second contact for the tier", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom<Tier>(1, 2),
        fc.array(invocation, { minLength: 1, maxLength: 6 }),
        async (tier, runs) => {
          logs.clear();
          const env = setup(tier);
          await runAll(env, tier, runs);

          const { contacts, requests } = env.connect;
          expect(contacts.length).toBeLessThanOrEqual(1);
          for (const c of contacts) {
            expect(c.input.Attributes?.["incidentId"]).toBe(ID);
            expect(c.input.Attributes?.["tier"]).toBe(String(tier));
          }
          // The same client token on every request is what keeps the contact single.
          expect(new Set(requests.map((r) => r.ClientToken)).size).toBeLessThanOrEqual(1);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("both tiers of one incident through one Connect place at most one contact each, never shared", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(invocation, { minLength: 1, maxLength: 4 }),
        fc.array(invocation, { minLength: 1, maxLength: 4 }),
        async (tier1Runs, tier2Runs) => {
          logs.clear();
          const connect = createFakeConnect();
          await runAll(setup(1, connect), 1, tier1Runs);
          await runAll(setup(2, connect), 2, tier2Runs);

          const tiers = connect.contacts.map((c) => c.input.Attributes?.["tier"]);
          expect(new Set(tiers).size).toBe(tiers.length);
          expect(tiers.length).toBeLessThanOrEqual(2);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("a lost answer followed by a retry still gives exactly one contact", async () => {
    const env = setup(1);
    await runAll(env, 1, [["lose-final"], []]);
    expect(env.connect.contacts).toHaveLength(1);
    expect(env.connect.requests.length).toBeGreaterThanOrEqual(2);
  });
});
