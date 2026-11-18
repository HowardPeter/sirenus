import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { incidentKey, rosterEntryKey } from "../../engine/table";
import { startBudget } from "../../shared/call-budget";
import { notifyCall, type NotifyCallDeps } from "../../notify-call/handler";
import { clientToken, runRealCall } from "../../notify-call/real-call";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { connectFault, createFakeConnect, type FakeConnect } from "../support/fake-connect";
import { createFakeSsm } from "../support/fake-ssm";
import { MemoryTable } from "../support/memory-table";

// Requirements 2.3, 2.4, 2.7: the Connect request of the real fork.
// Attribute names are in docs/briefs/m4-voice-operator-infra.md.

const ID = "inc-1";
const PREFIX = "/sirenus/dev";
const TOKEN_1 = "TASK-TOKEN-ONE-abc";
const TOKEN_2 = "TASK-TOKEN-TWO-def";
// Placeholders, not real numbers.
const DEST = "DEST-NUMBER-PLACEHOLDER";
const SOURCE = "SOURCE-NUMBER-PLACEHOLDER";
const SUMMARY = "Error budget burning fast";

let table: MemoryTable;
let connect: FakeConnect;
let deps: NotifyCallDeps;
let logs: ConsoleCapture;

function seedIncident(over: Record<string, unknown> = {}): void {
  table.put({
    ...incidentKey(ID),
    status: "open",
    seqCounter: 1,
    level: 2,
    tierStage: "tier1",
    started: true,
    summary: SUMMARY,
    occurredAt: new Date().toISOString(),
    ...over,
  });
}

function seedRoster(tier: 1 | 2): void {
  table.put({
    ...rosterEntryKey(tier),
    name: tier === 1 ? "Ada" : "Bob",
    role: tier === 1 ? "primary" : "secondary",
    tier,
    phoneParameterName: `${PREFIX}/oncall/tier${tier}`,
  });
}

beforeEach(() => {
  table = new MemoryTable();
  seedIncident();
  seedRoster(1);
  seedRoster(2);
  connect = createFakeConnect();
  const ssm = createFakeSsm({
    values: {
      [`${PREFIX}/oncall/tier1`]: DEST,
      [`${PREFIX}/oncall/tier2`]: DEST,
      [`${PREFIX}/connect/instance-id`]: "instance-1",
      [`${PREFIX}/connect/operator-flow-id`]: "flow-1",
      [`${PREFIX}/connect/source-number`]: SOURCE,
      [`${PREFIX}/operator/voice`]: JSON.stringify({ voiceId: "Matthew", engine: "generative" }),
    },
  });
  deps = {
    store: asyncStore(table),
    failures: { async sendTaskFailure() {} },
    timeline: { sleep: async () => {} },
    env: { CALL_MODE: "real", SSM_PREFIX: PREFIX },
    real: { ssm, connect: { startOutboundVoiceContact: (input) => connect.startOutboundVoiceContact({ ...input }) } },
  };
  logs = captureConsole();
});

afterEach(() => logs.restore());

const run = (taskToken = TOKEN_1, tier: 1 | 2 = 1) => notifyCall(deps, { incidentId: ID, tier, taskToken });

describe("Connect request of the real fork", () => {
  it("sends exactly the five contact attributes with the brief's names", async () => {
    await run();
    expect(connect.requests).toHaveLength(1);
    const attrs = connect.requests[0]?.Attributes ?? {};
    expect(Object.keys(attrs).sort()).toEqual(["incidentId", "script", "tier", "voiceEngine", "voiceId"]);
    expect(attrs["incidentId"]).toBe(ID);
    expect(attrs["tier"]).toBe("1");
    expect(attrs["voiceId"]).toBe("Matthew");
    expect(attrs["voiceEngine"]).toBe("generative");
    expect(attrs["script"]).toContain("Ada");
    expect(attrs["script"]).toContain(SUMMARY);
  });

  it("sends the tier as text 2 for the secondary", async () => {
    seedIncident({ tierStage: "tier2", level: 3 });
    await run(TOKEN_1, 2);
    expect(connect.requests[0]?.Attributes?.["tier"]).toBe("2");
    expect(connect.requests[0]?.Attributes?.["script"]).toContain("Bob");
  });

  it("derives ClientToken from the incident id and the tier", async () => {
    await run();
    expect(connect.requests[0]?.ClientToken).toBe(clientToken(ID, 1));
    expect(clientToken(ID, 1)).toContain(ID);
    expect(clientToken(ID, 1)).not.toBe(clientToken(ID, 2));
    expect(clientToken("inc-2", 1)).not.toBe(clientToken(ID, 1));
    expect(connect.requests[0]?.ClientToken).not.toContain(TOKEN_1);
  });

  it("puts no task token anywhere in the request", async () => {
    await run();
    expect(JSON.stringify(connect.requests)).not.toContain(TOKEN_1);
  });

  it("sends the configured ids and numbers to Connect", async () => {
    await run();
    expect(connect.requests[0]).toMatchObject({
      InstanceId: "instance-1",
      ContactFlowId: "flow-1",
      DestinationPhoneNumber: DEST,
      SourcePhoneNumber: SOURCE,
    });
  });
});

describe("token store on every run", () => {
  it("stores the task token of a run that placed a call", async () => {
    await run();
    expect(table.get(incidentKey(ID))?.["waitToken"]).toBe(TOKEN_1);
  });

  it("stores the new token on a retry and rings once, with an identical request", async () => {
    await run(TOKEN_1);
    await run(TOKEN_2);
    expect(table.get(incidentKey(ID))?.["waitToken"]).toBe(TOKEN_2);
    expect(connect.requests).toHaveLength(2);
    expect(connect.requests[1]).toEqual(connect.requests[0]);
    expect(connect.contacts).toHaveLength(1);
    expect(JSON.stringify(connect.requests)).not.toContain(TOKEN_2);
  });

  it("stores the token when the first answer was lost, and the retry does not ring again", async () => {
    connect.failNext(connectFault.loseAnswer(Object.assign(new Error("x"), { name: "AccessDeniedException" })));
    expect(await run(TOKEN_1)).toMatchObject({ status: "call_failed" });
    expect(table.get(incidentKey(ID))?.["waitToken"]).toBe(TOKEN_1);
    expect(await run(TOKEN_2)).toMatchObject({ status: "requested" });
    expect(table.get(incidentKey(ID))?.["waitToken"]).toBe(TOKEN_2);
    expect(connect.contacts).toHaveLength(1);
  });
});

describe("log lines", () => {
  it("logs call_placed with incidentId, tier and contactId only", async () => {
    await run();
    const lines = logs.byMsg("call_placed");
    expect(lines).toHaveLength(1);
    expect(Object.keys(lines[0]?.parsed ?? {}).sort()).toEqual(["contactId", "incidentId", "msg", "tier"]);
    expect(lines[0]?.parsed).toMatchObject({ incidentId: ID, tier: 1, contactId: "contact-1" });
    expect(logs.byMsg("call_requested_stub")).toHaveLength(0);
  });

  it("logs call_placed for an idempotency answer without a failure line", async () => {
    connect.failNext(connectFault.reject(Object.assign(new Error("x"), { name: "IdempotencyException" })));
    expect(await run()).toMatchObject({ status: "requested" });
    expect(logs.byMsg("call_placed")).toHaveLength(1);
    expect(logs.byMsg("call_start_failed")).toHaveLength(0);
  });

  it("logs call_skipped with reason acked and makes no request", async () => {
    seedIncident({ ack: { tier: 1, channel: "web" } });
    expect(await run()).toMatchObject({ status: "skipped", reason: "acked" });
    const lines = logs.byMsg("call_skipped");
    expect(lines).toHaveLength(1);
    expect(Object.keys(lines[0]?.parsed ?? {}).sort()).toEqual(["incidentId", "msg", "reason", "tier"]);
    expect(lines[0]?.parsed).toMatchObject({ incidentId: ID, tier: 1, reason: "acked" });
    expect(connect.requests).toHaveLength(0);
    expect(logs.byMsg("call_placed")).toHaveLength(0);
  });

  it("logs call_skipped with reason stage_moved when the stage moved after the token store", async () => {
    seedIncident({ tierStage: "tier2" });
    const outcome = await runRealCall(deps.real!, {
      store: deps.store,
      incidentId: ID,
      tier: 1,
      seq: 2,
      entry: { name: "Ada", role: "primary", tier: 1, phoneParameterName: `${PREFIX}/oncall/tier1` },
      prefix: PREFIX,
      budget: startBudget(),
    });
    expect(outcome).toEqual({ kind: "skipped", reason: "stage_moved" });
    expect(logs.byMsg("call_skipped")[0]?.parsed).toMatchObject({ incidentId: ID, tier: 1, reason: "stage_moved" });
    expect(connect.requests).toHaveLength(0);
  });

  it("never logs the task token, a number or the summary", async () => {
    await run();
    const text = logs.lines().map((l) => l.raw).join("\n");
    for (const secret of [TOKEN_1, DEST, SOURCE, SUMMARY]) expect(text).not.toContain(secret);
  });
});
