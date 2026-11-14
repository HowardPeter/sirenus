import { beforeEach, describe, expect, it } from "vitest";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { incidentKey } from "../../engine/table";
import { markWaitEnded, WaitEndedStageError } from "../../mark-wait-ended/guard";

const ID = "inc-1";
const deps = (table: MemoryTable) => ({
  store: asyncStore(table),
  now: () => new Date("2026-01-01T00:00:00.000Z"),
  sleep: async () => {},
});

let table: MemoryTable;

function seed(extra: Record<string, unknown> = {}): void {
  table.put({
    ...incidentKey(ID),
    status: "open",
    level: 2,
    tierStage: "tier1",
    seqCounter: 3,
    started: true,
    waitToken: "tok",
    ...extra,
  });
}

const incident = () => table.get(incidentKey(ID));
const events = () => table.query(ID, "E#");

beforeEach(() => {
  table = new MemoryTable();
});

describe("markWaitEnded tier 1", () => {
  it("writes escalated, raises to level 3, moves to tier 2 and clears the token", async () => {
    seed();
    expect(await markWaitEnded(deps(table), { incidentId: ID, tier: 1 })).toBe("escalate");
    expect(incident()).toMatchObject({ level: 3, tierStage: "tier2", seqCounter: 4 });
    expect(incident()?.["waitToken"]).toBeUndefined();
    expect(events()).toMatchObject([{ seq: 4, type: "escalated", tier: 1 }]);
  });

  it("is idempotent on retry", async () => {
    seed();
    await markWaitEnded(deps(table), { incidentId: ID, tier: 1 });
    expect(await markWaitEnded(deps(table), { incidentId: ID, tier: 1 })).toBe("escalate");
    expect(events()).toHaveLength(1);
    expect(incident()?.["seqCounter"]).toBe(4);
  });

  it("returns acked and writes nothing when an ack is recorded", async () => {
    seed({ ack: { tier: 1, name: "Ada", role: "primary", channel: "phone" } });
    expect(await markWaitEnded(deps(table), { incidentId: ID, tier: 1 })).toBe("acked");
    expect(events()).toHaveLength(0);
    expect(incident()).toMatchObject({ level: 2, tierStage: "tier1" });
  });

  it("returns closed for a closed or unknown incident and writes nothing", async () => {
    seed({ status: "closed" });
    expect(await markWaitEnded(deps(table), { incidentId: ID, tier: 1 })).toBe("closed");
    expect(await markWaitEnded(deps(table), { incidentId: "nope", tier: 1 })).toBe("closed");
    expect(events()).toHaveLength(0);
  });

  it("rejects an incident that is not at tier 1 stage", async () => {
    seed({ tierStage: "tier2" });
    await expect(markWaitEnded(deps(table), { incidentId: ID, tier: 1 })).rejects.toBeInstanceOf(
      WaitEndedStageError,
    );
  });
});

describe("markWaitEnded tier 2", () => {
  it("writes unacknowledged, exhausts the stage and keeps level 3 and the incident open", async () => {
    seed({ level: 3, tierStage: "tier2" });
    expect(await markWaitEnded(deps(table), { incidentId: ID, tier: 2 })).toBe("escalate");
    expect(incident()).toMatchObject({ status: "open", level: 3, tierStage: "exhausted", seqCounter: 4 });
    expect(events()).toMatchObject([{ seq: 4, type: "unacknowledged", tier: 2 }]);
  });

  it("returns acked when acked, and closed when closed, without writing", async () => {
    seed({ level: 3, tierStage: "tier2", ack: { tier: 2, name: "Bo", role: "secondary", channel: "web" } });
    expect(await markWaitEnded(deps(table), { incidentId: ID, tier: 2 })).toBe("acked");
    table.put({ ...incidentKey(ID), status: "closed", tierStage: "tier2", seqCounter: 3 });
    expect(await markWaitEnded(deps(table), { incidentId: ID, tier: 2 })).toBe("closed");
    expect(events()).toHaveLength(0);
  });

  it("is idempotent on retry", async () => {
    seed({ level: 3, tierStage: "tier2" });
    await markWaitEnded(deps(table), { incidentId: ID, tier: 2 });
    expect(await markWaitEnded(deps(table), { incidentId: ID, tier: 2 })).toBe("escalate");
    expect(events()).toHaveLength(1);
  });
});
