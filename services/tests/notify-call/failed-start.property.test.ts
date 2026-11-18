import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { incidentKey, rosterEntryKey } from "../../engine/table";
import { notifyCall, type NotifyCallDeps } from "../../notify-call/handler";
import type { ConnectStarter } from "../../notify-call/real-call";
import {
  FLOW_ID_SUFFIX,
  INSTANCE_ID_SUFFIX,
  PARAMETER_NOT_FOUND,
  SOURCE_NUMBER_SUFFIX,
  VOICE_SUFFIX,
} from "../../notify-call/config";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { createFakeClock } from "../support/fake-clock";
import { connectFault, createFakeConnect } from "../support/fake-connect";
import { createFakeSsm, namedError } from "../support/fake-ssm";
import { MemoryTable } from "../support/memory-table";

// Feature: voice-operator, Property 5: A failed start leaves the wait live, writes no timeline event, sends no failure signal and logs one three-field call_start_failed
// Validates: Requirements 3.1, 3.3, 3.4, 3.5

const NUM_RUNS = 100;
const ID = "inc-1";
const TOKEN = "TOKEN-SECRET-abc123";
const PREFIX = "/sirenus/dev";
const DEST = "+15550100123";
const SOURCE = "+15550100999";
const LEAK = `raw message with ${DEST}`;
const VOICE = JSON.stringify({ voiceId: "Matthew", engine: "generative" });
const phoneName = (tier: 1 | 2) => `${PREFIX}/oncall/tier${tier}`;

const NON_TRANSIENT = [
  "AccessDeniedException",
  "InvalidParameterException",
  "DestinationNotAllowedException",
  "LimitExceededException",
  "ResourceNotFoundException",
  "KMSInvalidStateException",
];
const TRANSIENT = ["ThrottlingException", "ServiceUnavailable", "InternalServerError", "TimeoutError"];

/** A failing fault list: a non-transient error ends at once; three transient errors exhaust the retries. */
interface Faults {
  readonly names: string[];
  readonly expectedCode: string;
}
const faultsArb: fc.Arbitrary<Faults> = fc.oneof(
  fc
    .tuple(fc.constantFrom(...NON_TRANSIENT), fc.array(fc.constantFrom(...NON_TRANSIENT, ...TRANSIENT), { maxLength: 2 }))
    .map(([first, rest]) => ({ names: [first, ...rest], expectedCode: first })),
  fc
    .array(fc.constantFrom(...TRANSIENT), { minLength: 3, maxLength: 3 })
    .map((names) => ({ names, expectedCode: names[2] as string })),
);

type Tier = 1 | 2;
type Scenario =
  | { kind: "ssm-error"; tier: Tier; faults: Faults }
  | { kind: "connect-error"; tier: Tier; faults: Faults }
  | { kind: "ssm-invalid"; tier: Tier; names: string[] }
  | { kind: "ssm-empty"; tier: Tier; names: string[] };

const nameSubset = (tier: Tier) =>
  fc.subarray(
    [
      phoneName(tier),
      `${PREFIX}${INSTANCE_ID_SUFFIX}`,
      `${PREFIX}${FLOW_ID_SUFFIX}`,
      `${PREFIX}${SOURCE_NUMBER_SUFFIX}`,
      `${PREFIX}${VOICE_SUFFIX}`,
    ],
    { minLength: 1 },
  );

const scenarioArb: fc.Arbitrary<Scenario> = fc.constantFrom<Tier>(1, 2).chain((tier) =>
  fc.oneof<fc.Arbitrary<Scenario>[]>(
    faultsArb.map((faults) => ({ kind: "ssm-error", tier, faults })),
    faultsArb.map((faults) => ({ kind: "connect-error", tier, faults })),
    nameSubset(tier).map((names) => ({ kind: "ssm-invalid", tier, names })),
    nameSubset(tier).map((names) => ({ kind: "ssm-empty", tier, names })),
  ),
);

/** Adapts the fake to the step's Connect port (the fake's input type has an index signature). */
const starter = (c: ReturnType<typeof createFakeConnect>): ConnectStarter => ({
  startOutboundVoiceContact: (input) => c.startOutboundVoiceContact({ ...input }),
});

function seed(table: MemoryTable, tier: Tier): void {
  table.put({
    ...incidentKey(ID),
    status: "open",
    seqCounter: 1,
    level: 2,
    tierStage: `tier${tier}`,
    started: true,
    summary: "Checkout errors are high.",
    occurredAt: "2026-01-01T00:00:00Z",
  });
  for (const t of [1, 2] as const) {
    table.put({
      ...rosterEntryKey(t),
      name: t === 1 ? "Ada" : "Bob",
      role: t === 1 ? "primary" : "secondary",
      tier: t,
      phoneParameterName: phoneName(t),
    });
  }
}

function storedValues(tier: Tier): Record<string, string> {
  return {
    [phoneName(tier)]: DEST,
    [`${PREFIX}${INSTANCE_ID_SUFFIX}`]: "instance-x",
    [`${PREFIX}${FLOW_ID_SUFFIX}`]: "flow-x",
    [`${PREFIX}${SOURCE_NUMBER_SUFFIX}`]: SOURCE,
    [`${PREFIX}${VOICE_SUFFIX}`]: VOICE,
  };
}

let logs: ConsoleCapture;
beforeEach(() => {
  logs = captureConsole();
});
afterEach(() => logs.restore());

describe("Property 5: failed call starts", () => {
  it("any SSM or Connect failure leaves the wait live and logs one three-field call_start_failed", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        logs.clear();
        const table = new MemoryTable();
        const signals: { token: string; error: string }[] = [];
        seed(table, s.tier);

        const values = storedValues(s.tier);
        if (s.kind === "ssm-empty") for (const n of s.names) values[n] = "";
        const ssm = createFakeSsm({ values, invalidNames: s.kind === "ssm-invalid" ? s.names : [] });
        const connect = createFakeConnect();
        let expectedCode = PARAMETER_NOT_FOUND;
        if (s.kind === "ssm-error") {
          ssm.failNext(...s.faults.names.map((n) => namedError(n, LEAK)));
          expectedCode = s.faults.expectedCode;
        }
        if (s.kind === "connect-error") {
          connect.failNext(...s.faults.names.map((n) => connectFault.reject(namedError(n, LEAK))));
          expectedCode = s.faults.expectedCode;
        }

        const clock = createFakeClock();
        const deps: NotifyCallDeps = {
          store: asyncStore(table),
          failures: {
            async sendTaskFailure(token, error) {
              signals.push({ token, error });
            },
          },
          timeline: { sleep: async () => {}, now: () => new Date("2026-01-01T00:01:00Z") },
          env: { CALL_MODE: "real", SSM_PREFIX: PREFIX },
          real: { ssm, connect: starter(connect) },
          clock,
        };

        const settled = await clock.settle(notifyCall(deps, { incidentId: ID, tier: s.tier, taskToken: TOKEN }));
        if (!settled.ok) throw settled.error;

        // 3.1, 3.3: the step returns normally and the wait stays live (open, same stage, token stored, no ack).
        expect(settled.value).toMatchObject({ status: "call_failed", errorCode: expectedCode });
        expect(table.get(incidentKey(ID))).toMatchObject({
          status: "open",
          tierStage: `tier${s.tier}`,
          waitToken: TOKEN,
        });
        expect(table.get(incidentKey(ID))?.["ack"]).toBeUndefined();

        // 3.5: only `call_requested` is on the timeline, and no failure signal was sent.
        const events = table.query(ID, "E#");
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ type: "call_requested", tier: s.tier });
        expect(signals).toEqual([]);

        // 3.4: exactly one `call_start_failed` line, carrying only incidentId, tier and errorCode.
        const lines = logs.byMsg("call_start_failed");
        expect(lines).toHaveLength(1);
        expect(lines[0]?.parsed).toEqual({
          msg: "call_start_failed",
          incidentId: ID,
          tier: s.tier,
          errorCode: expectedCode,
        });

        // No number, raw error message or token in any log line.
        const all = logs.lines().map((l) => l.raw).join("\n");
        for (const secret of [DEST, SOURCE, LEAK, TOKEN]) expect(all).not.toContain(secret);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("baseline: with no fault the same setup places the call and logs no call_start_failed", async () => {
    const table = new MemoryTable();
    seed(table, 1);
    const connect = createFakeConnect();
    const deps: NotifyCallDeps = {
      store: asyncStore(table),
      failures: { async sendTaskFailure() {} },
      timeline: { sleep: async () => {}, now: () => new Date("2026-01-01T00:01:00Z") },
      env: { CALL_MODE: "real", SSM_PREFIX: PREFIX },
      real: { ssm: createFakeSsm({ values: storedValues(1) }), connect: starter(connect) },
      clock: createFakeClock(),
    };
    await expect(notifyCall(deps, { incidentId: ID, tier: 1, taskToken: TOKEN })).resolves.toMatchObject({
      status: "requested",
    });
    expect(connect.contacts).toHaveLength(1);
    expect(logs.byMsg("call_start_failed")).toHaveLength(0);
  });
});
