import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { incidentKey, timelineEventKey } from "../../engine/table";
import { createNotifyLightHandler } from "../../notify-light/handler";

const ID = "inc-1";
const NOW = () => new Date("2026-01-01T00:00:00.000Z");

let table: MemoryTable;
let effect: ReturnType<typeof vi.fn>;
let handler: ReturnType<typeof createNotifyLightHandler>;

function seed(status = "open"): void {
  table.put({ ...incidentKey(ID), status, seqCounter: 1, level: 2, tierStage: "tier1", started: true });
}

beforeEach(() => {
  table = new MemoryTable();
  effect = vi.fn(async () => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
  handler = createNotifyLightHandler(() => ({
    store: asyncStore(table),
    timeline: { now: NOW, sleep: async () => {} },
    applyEffect: effect,
  }));
});

afterEach(() => vi.restoreAllMocks());

describe("notify-light", () => {
  it("writes light_set at the given level, then calls the light effect", async () => {
    seed();
    const out = await handler({ incidentId: ID, level: 2 });
    expect(out).toEqual({ result: "written" });
    expect(table.get(timelineEventKey(ID, 2))).toMatchObject({ type: "light_set", lightLevel: 2 });
    expect(effect).toHaveBeenCalledWith({ incidentId: ID, lightLevel: 2 });
  });

  it("is idempotent on retry: one event, effect still re-applied", async () => {
    seed();
    await handler({ incidentId: ID, level: 3 });
    const out = await handler({ incidentId: ID, level: 3 });
    expect(out).toEqual({ result: "duplicate" });
    expect(table.query(ID, "E#")).toHaveLength(1);
    expect(effect).toHaveBeenCalledTimes(2);
  });

  it("uses a separate step key per level", async () => {
    seed();
    await handler({ incidentId: ID, level: 2 });
    await handler({ incidentId: ID, level: 3 });
    expect(table.query(ID, "E#").map((e) => e["lightLevel"])).toEqual([2, 3]);
  });

  it("returns normally and skips the effect when the incident is closed or unknown", async () => {
    seed("closed");
    expect(await handler({ incidentId: ID, level: 2 })).toEqual({ result: "not_open" });
    expect(await handler({ incidentId: "nope", level: 2 })).toEqual({ result: "not_open" });
    expect(effect).not.toHaveBeenCalled();
    expect(table.query(ID, "E#")).toHaveLength(0);
  });

  it("rejects malformed input", async () => {
    await expect(handler({ incidentId: "", level: 2 })).rejects.toThrow();
    await expect(handler({ incidentId: ID, level: 1 } as never)).rejects.toThrow();
  });

  it("logs light_set_stub with ids only", async () => {
    seed();
    await handler({ incidentId: ID, level: 2 });
    expect(console.log).toHaveBeenCalledWith(
      JSON.stringify({ msg: "light_set_stub", incidentId: ID, lightLevel: 2, seq: 2 }),
    );
  });
});
