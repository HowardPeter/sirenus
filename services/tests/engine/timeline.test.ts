import { beforeEach, describe, expect, it } from "vitest";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { createDynamoStore, toTransactItem } from "../../engine/store.js";
import { incidentKey, timelineEventKey } from "../../engine/table.js";
import { TimelineWriteError, writeTimelineEvent, type TimelineEventBody } from "../../engine/timeline.js";

const ID = "inc-1";
const fixedNow = () => new Date("2026-01-01T00:00:00.000Z");
const noSleep = async () => {};
const opts = { now: fixedNow, sleep: noSleep };

let table: MemoryTable;
let store: ReturnType<typeof asyncStore>;

function seedIncident(status = "open", seqCounter = 1): void {
  table.put({ ...incidentKey(ID), status, seqCounter, level: 2, tierStage: "tier1", started: true });
}

const light = (lightLevel: 0 | 1 | 2 | 3): TimelineEventBody => ({ type: "light_set", lightLevel });
const call: TimelineEventBody = { type: "call_requested", tier: 1, name: "Ada", role: "primary" };

function events() {
  return table.query(ID, "E#");
}

beforeEach(() => {
  table = new MemoryTable();
  store = asyncStore(table);
  seedIncident();
});

describe("writeTimelineEvent", () => {
  it("writes counter, event and marker together with the next sequence number", async () => {
    const result = await writeTimelineEvent(store, ID, "light:2", light(2), opts);
    expect(result).toEqual({ outcome: "written", seq: 2 });
    expect(table.get(incidentKey(ID))?.["seqCounter"]).toBe(2);
    expect(table.get(timelineEventKey(ID, 2))).toMatchObject({
      incidentId: ID,
      seq: 2,
      type: "light_set",
      lightLevel: 2,
      at: "2026-01-01T00:00:00.000Z",
    });
    expect(table.query(ID, "S#")).toEqual([{ pk: ID, sk: "S#light:2", seq: 2 }]);
  });

  it("is idempotent on the step marker: same step key writes nothing and returns the first seq", async () => {
    await writeTimelineEvent(store, ID, "call:1", call, opts);
    const writes = table.writes;
    const again = await writeTimelineEvent(store, ID, "call:1", call, opts);
    expect(again).toEqual({ outcome: "duplicate", seq: 2 });
    expect(table.writes).toBe(writes);
    expect(events()).toHaveLength(1);
  });

  it("retries a conflicting transaction after a fixed delay and leaves no gap", async () => {
    const delays: number[] = [];
    table.conflictNext(2);
    const result = await writeTimelineEvent(store, ID, "light:2", light(2), {
      ...opts,
      retryDelayMs: 7,
      sleep: async (ms) => void delays.push(ms),
    });
    expect(result).toEqual({ outcome: "written", seq: 2 });
    expect(delays).toEqual([7, 7]);
    expect(table.get(incidentKey(ID))?.["seqCounter"]).toBe(2);
  });

  it("takes the next number when a parallel writer commits first", async () => {
    let fired = false;
    table.setBeforeWriteHook(() => {
      if (fired) return;
      fired = true;
      // A competing writer commits seq 2 just before ours is evaluated.
      table.transactWrite([
        { kind: "update", key: incidentKey(ID), add: { seqCounter: 1 } },
        { kind: "put", item: { ...timelineEventKey(ID, 2), seq: 2, type: "light_set" } },
      ]);
    });
    const result = await writeTimelineEvent(store, ID, "call:1", call, opts);
    expect(result).toEqual({ outcome: "written", seq: 3 });
    expect(events().map((e) => e["seq"])).toEqual([2, 3]);
  });

  it("gives up after the bounded number of attempts and consumes nothing", async () => {
    table.conflictNext(10);
    await expect(
      writeTimelineEvent(store, ID, "light:2", light(2), { ...opts, maxAttempts: 3 }),
    ).rejects.toBeInstanceOf(TimelineWriteError);
    expect(table.get(incidentKey(ID))?.["seqCounter"]).toBe(1);
    expect(events()).toHaveLength(0);
  });

  it("recovers after a lost response: the retry finds the marker", async () => {
    table.failWriteAt(table.writes + 1, "after");
    await expect(writeTimelineEvent(store, ID, "light:2", light(2), opts)).rejects.toThrow();
    const retry = await writeTimelineEvent(store, ID, "light:2", light(2), opts);
    expect(retry).toEqual({ outcome: "duplicate", seq: 2 });
    expect(events()).toHaveLength(1);
  });

  it("writes nothing when the incident is closed or missing", async () => {
    seedIncident("closed", 5);
    expect(await writeTimelineEvent(store, ID, "call:1", call, opts)).toEqual({ outcome: "not_open" });
    expect(await writeTimelineEvent(store, "nope", "call:1", call, opts)).toEqual({ outcome: "not_open" });
    expect(events()).toHaveLength(0);
  });

  it("never changes an existing event item", async () => {
    await writeTimelineEvent(store, ID, "light:2", light(2), opts);
    const before = table.get(timelineEventKey(ID, 2));
    await writeTimelineEvent(store, ID, "call:1", call, opts);
    expect(table.get(timelineEventKey(ID, 2))).toEqual(before);
  });
});

describe("lightLevel on the incident item", () => {
  it("is absent before the first light_set", () => {
    expect(table.get(incidentKey(ID))).not.toHaveProperty("lightLevel");
  });

  it.each([2, 3] as const)("is stored with light_set %i in the same write as the counter", async (lvl) => {
    const result = await writeTimelineEvent(store, ID, `light:${lvl}`, light(lvl), opts);
    expect(result).toEqual({ outcome: "written", seq: 2 });
    expect(table.get(incidentKey(ID))).toMatchObject({ lightLevel: lvl, seqCounter: 2 });
  });

  it("follows the latest light_set", async () => {
    await writeTimelineEvent(store, ID, "light:2", light(2), opts);
    await writeTimelineEvent(store, ID, "light:3", light(3), opts);
    expect(table.get(incidentKey(ID))?.["lightLevel"]).toBe(3);
  });

  it("is not written by other event types", async () => {
    await writeTimelineEvent(store, ID, "call:1", call, opts);
    expect(table.get(incidentKey(ID))).not.toHaveProperty("lightLevel");
    await writeTimelineEvent(store, ID, "light:2", light(2), opts);
    await writeTimelineEvent(store, ID, "call:2", call, opts);
    expect(table.get(incidentKey(ID))?.["lightLevel"]).toBe(2);
  });

  it("leaves level with its M3 meaning", async () => {
    await writeTimelineEvent(store, ID, "light:3", light(3), opts);
    expect(table.get(incidentKey(ID))).toMatchObject({ level: 2, lightLevel: 3 });
  });

  it("is not written for a duplicate step key", async () => {
    await writeTimelineEvent(store, ID, "light:2", light(2), opts);
    await writeTimelineEvent(store, ID, "light:2", light(3), opts);
    expect(table.get(incidentKey(ID))?.["lightLevel"]).toBe(2);
  });
});

describe("DynamoDB compilation", () => {
  it("compiles the timeline transaction to expressions", () => {
    const update = toTransactItem("T", {
      kind: "update",
      key: incidentKey(ID),
      add: { seqCounter: 1 },
      when: [
        { kind: "attrEquals", attr: "status", value: "open" },
        { kind: "attrEquals", attr: "seqCounter", value: 4 },
      ],
    });
    expect(update.Update).toMatchObject({
      TableName: "T",
      UpdateExpression: "ADD #a0 :a0",
      ConditionExpression: "#c0 = :c0 AND #c1 = :c1",
      ExpressionAttributeNames: { "#a0": "seqCounter", "#c0": "status", "#c1": "seqCounter" },
      ExpressionAttributeValues: { ":a0": 1, ":c0": "open", ":c1": 4 },
    });
    const put = toTransactItem("T", { kind: "put", item: { pk: "a", sk: "b" }, when: [{ kind: "itemNotExists" }] });
    expect(put.Put).toMatchObject({
      ConditionExpression: "attribute_not_exists(#pk)",
      ExpressionAttributeNames: { "#pk": "pk" },
    });
  });

  it("sends the compiled items through the document client", async () => {
    const sent: unknown[] = [];
    const client = { send: async (cmd: unknown) => (sent.push(cmd), {}) };
    const dynamo = createDynamoStore(client as never, "T");
    await dynamo.transactWrite([{ kind: "put", item: { pk: "a", sk: "b" } }]);
    expect(sent).toHaveLength(1);
    expect((sent[0] as { input: { TransactItems: unknown[] } }).input.TransactItems).toHaveLength(1);
  });
});
