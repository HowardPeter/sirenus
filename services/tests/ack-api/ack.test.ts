import { beforeEach, describe, expect, it } from "vitest";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { incidentKey, rosterEntryKey } from "../../engine/table";
import { recordAck, type AckDeps, type TaskReleaser } from "../../ack-api/ack";

const ID = "inc-1";
const now = () => new Date("2026-01-01T00:00:00.000Z");
const sleep = async () => {};

let table: MemoryTable;
let sent: { token: string; output: string }[];
let release: TaskReleaser;
let deps: AckDeps;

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

function acks() {
  return table.query(ID, "E#").filter((e) => e["type"] === "acked");
}

beforeEach(() => {
  table = new MemoryTable();
  sent = [];
  release = {
    async sendTaskSuccess(token, output) {
      sent.push({ token, output });
    },
  };
  deps = { store: asyncStore(table), tasks: release, now, sleep };
  table.put({ ...rosterEntryKey(1), name: "Ada", role: "primary", tier: 1, phoneParameterName: "/p/1" });
  table.put({ ...rosterEntryKey(2), name: "Bo", role: "secondary", tier: 2, phoneParameterName: "/p/2" });
});

describe("recordAck", () => {
  it("records a tier 1 ack with a live wait and releases it", async () => {
    seed();
    expect(await recordAck(deps, ID, "phone")).toEqual({ result: "acked", tier: 1, channel: "phone" });
    expect(acks()).toEqual([
      expect.objectContaining({ seq: 4, tier: 1, name: "Ada", role: "primary", channel: "phone" }),
    ]);
    expect(table.get(incidentKey(ID))).toMatchObject({
      seqCounter: 4,
      ack: { tier: 1, name: "Ada", role: "primary", channel: "phone" },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.token).toBe("tok-1");
  });

  it("derives tier 2 from the tier 2 stage", async () => {
    seed({ tierStage: "tier2", waitToken: "tok-2", level: 3 });
    expect(await recordAck(deps, ID, "web")).toEqual({ result: "acked", tier: 2, channel: "web" });
    expect(sent[0]?.token).toBe("tok-2");
  });

  it("acks as tier 2 in the exhausted stage and sends no token", async () => {
    seed({ tierStage: "exhausted", level: 3, waitToken: undefined });
    table.update({ key: incidentKey(ID), remove: ["waitToken"] });
    expect(await recordAck(deps, ID, "web")).toEqual({ result: "acked", tier: 2, channel: "web" });
    expect(sent).toHaveLength(0);
    expect(table.get(incidentKey(ID))).toMatchObject({ status: "open", level: 3 });
  });

  it("answers already_acked with the first tier and channel, writing nothing", async () => {
    seed();
    await recordAck(deps, ID, "phone");
    const writes = table.writes;
    expect(await recordAck(deps, ID, "web")).toEqual({ result: "already_acked", tier: 1, channel: "phone" });
    expect(table.writes).toBe(writes);
    expect(acks()).toHaveLength(1);
  });

  it("answers already_acked for an acked and closed incident", async () => {
    seed({ status: "closed", ack: { tier: 2, name: "Bo", role: "secondary", channel: "web" } });
    expect(await recordAck(deps, ID, "phone")).toEqual({ result: "already_acked", tier: 2, channel: "web" });
  });

  it("answers not_waiting for a closed never-acked incident", async () => {
    seed({ status: "closed" });
    expect(await recordAck(deps, ID, "web")).toEqual({ result: "not_waiting" });
    expect(acks()).toHaveLength(0);
  });

  it("answers not_waiting when no wait is live (between escalated and tier 2 call)", async () => {
    seed({ tierStage: "tier2", waitToken: undefined });
    table.update({ key: incidentKey(ID), remove: ["waitToken"] });
    expect(await recordAck(deps, ID, "phone")).toEqual({ result: "not_waiting" });
    expect(acks()).toHaveLength(0);
  });

  it("answers not_found for an unknown incident", async () => {
    expect(await recordAck(deps, "nope", "web")).toEqual({ result: "not_found" });
  });

  it("keeps the ack and answers acked when the release fails", async () => {
    seed();
    deps = {
      ...deps,
      tasks: {
        async sendTaskSuccess() {
          throw Object.assign(new Error("boom"), { name: "ServiceUnavailable" });
        },
      },
    };
    expect(await recordAck(deps, ID, "web")).toMatchObject({ result: "acked" });
    expect(acks()).toHaveLength(1);
  });

  it("counts a finished task as released", async () => {
    seed();
    deps = {
      ...deps,
      tasks: {
        async sendTaskSuccess() {
          throw Object.assign(new Error("done"), { name: "TaskTimedOut" });
        },
      },
    };
    expect(await recordAck(deps, ID, "web")).toMatchObject({ result: "acked" });
  });

  it("retries a conflict and loses to a concurrent ack as already_acked", async () => {
    seed();
    table.conflictNext(1);
    // The concurrent ack lands while the first attempt is cancelled.
    table.setBeforeWriteHook(() => {
      table.setBeforeWriteHook(undefined);
      table.update({
        key: incidentKey(ID),
        set: { ack: { tier: 1, name: "Ada", role: "primary", channel: "phone" } },
        add: { seqCounter: 1 },
      });
    });
    expect(await recordAck(deps, ID, "web")).toEqual({ result: "already_acked", tier: 1, channel: "phone" });
    expect(sent).toHaveLength(0);
  });

  it("never exposes the wait token in the result", async () => {
    seed();
    expect(JSON.stringify(await recordAck(deps, ID, "web"))).not.toContain("tok-1");
  });
});
