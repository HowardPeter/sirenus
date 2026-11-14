// Ack API status table (design.md "Ack API"), driven through the handler over the real recordAck.
// **Validates: Requirements 5.1, 5.3, 5.4, 5.5, 5.8**
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { beforeEach, describe, expect, it } from "vitest";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { incidentKey, rosterEntryKey } from "../../engine/table";
import { recordAck } from "../../ack-api/ack";
import { createAckHandler } from "../../ack-api/handler";

const ID = "inc-1";
let table: MemoryTable;
let sent: string[];
let handle: ReturnType<typeof createAckHandler>;

function seed(extra: Record<string, unknown> = {}): void {
  table.put({
    ...incidentKey(ID),
    status: "open",
    level: 2,
    tierStage: "tier1",
    seqCounter: 3,
    started: true,
    waitToken: "tok-1",
    ...extra,
  });
}

async function ack(channel: string, incidentId: string = ID) {
  const res = (await handle({
    body: JSON.stringify({ incidentId, channel }),
    isBase64Encoded: false,
  } as APIGatewayProxyEventV2)) as { statusCode: number; body: string };
  return { status: res.statusCode, body: JSON.parse(res.body) as Record<string, unknown>, raw: res.body };
}

const ackedEvents = () => table.query(ID, "E#").filter((e) => e["type"] === "acked");

beforeEach(() => {
  table = new MemoryTable();
  sent = [];
  table.put({ ...rosterEntryKey(1), name: "Ada", role: "primary", tier: 1, phoneParameterName: "/p/1" });
  table.put({ ...rosterEntryKey(2), name: "Bo", role: "secondary", tier: 2, phoneParameterName: "/p/2" });
  const deps = {
    store: asyncStore(table),
    tasks: {
      async sendTaskSuccess(token: string) {
        sent.push(token);
      },
    },
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    sleep: async () => {},
  };
  handle = createAckHandler({ recordAck: (id, channel) => recordAck(deps, id, channel) });
});

describe("Ack API status table", () => {
  it("200 acked: first ack with a live wait, token never in the body", async () => {
    seed();
    const res = await ack("phone");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ result: "acked", tier: 1, channel: "phone" });
    expect(res.raw).not.toContain("tok-1");
    expect(sent).toEqual(["tok-1"]);
  });

  it("200 acked: exhausted stage is recorded as tier 2 and releases nothing", async () => {
    seed({ tierStage: "exhausted", level: 3 });
    table.update({ key: incidentKey(ID), remove: ["waitToken"] });
    const res = await ack("web");
    expect(res).toMatchObject({ status: 200, body: { result: "acked", tier: 2, channel: "web" } });
    expect(sent).toHaveLength(0);
  });

  it("200 already_acked: repeat keeps first tier and channel and writes nothing", async () => {
    seed();
    await ack("phone");
    const writes = table.writes;
    const res = await ack("web");
    expect(res).toMatchObject({ status: 200, body: { result: "already_acked", tier: 1, channel: "phone" } });
    expect(table.writes).toBe(writes);
    expect(ackedEvents()).toHaveLength(1);
  });

  it("200 already_acked: acked then closed incident", async () => {
    seed({ status: "closed", ack: { tier: 2, name: "Bo", role: "secondary", channel: "web" } });
    expect(await ack("phone")).toMatchObject({
      status: 200,
      body: { result: "already_acked", tier: 2, channel: "web" },
    });
  });

  it("409 not_waiting: closed and never acked", async () => {
    seed({ status: "closed" });
    expect(await ack("web")).toMatchObject({ status: 409, body: { result: "not_waiting" } });
    expect(ackedEvents()).toHaveLength(0);
  });

  it("409 not_waiting: between escalated and the tier 2 call_requested", async () => {
    seed({ tierStage: "tier2", level: 3 });
    table.update({ key: incidentKey(ID), remove: ["waitToken"] });
    const writes = table.writes;
    expect(await ack("phone")).toMatchObject({ status: 409, body: { result: "not_waiting" } });
    expect(table.writes).toBe(writes);
    expect(sent).toHaveLength(0);
  });

  it("404 not_found: unknown incident id", async () => {
    expect(await ack("web", "missing-1")).toMatchObject({ status: 404, body: { result: "not_found" } });
  });

  it("400 bad_request: bad channel", async () => {
    seed();
    expect(await ack("sms")).toMatchObject({ status: 400, body: { result: "bad_request" } });
    expect(ackedEvents()).toHaveLength(0);
  });

  it("500 internal_error: store failure before commit leaves nothing recorded", async () => {
    seed();
    table.failWriteAt(table.writes + 1, "before");
    const res = await ack("web");
    expect(res).toMatchObject({ status: 500, body: { result: "internal_error" } });
    expect(ackedEvents()).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  describe("late tier 1 phone ack after escalation", () => {
    it("gets 409 while no wait is live, then is recorded as a tier 2 ack once the tier 2 wait is live", async () => {
      seed();
      // escalated: tier 1 wait ended, level 3, token cleared, no tier 2 call yet.
      table.update({
        key: incidentKey(ID),
        set: { tierStage: "tier2", level: 3 },
        remove: ["waitToken"],
        add: { seqCounter: 1 },
      });
      expect(await ack("phone")).toMatchObject({ status: 409, body: { result: "not_waiting" } });
      expect(ackedEvents()).toHaveLength(0);

      // tier 2 call_requested stored its token: the wait is live.
      table.update({ key: incidentKey(ID), set: { waitToken: "tok-2" }, add: { seqCounter: 1 } });
      const res = await ack("phone");
      expect(res).toMatchObject({ status: 200, body: { result: "acked", tier: 2, channel: "phone" } });
      expect(sent).toEqual(["tok-2"]);
      expect(ackedEvents()).toEqual([expect.objectContaining({ tier: 2, name: "Bo", channel: "phone" })]);
    });
  });
});
