import { describe, expect, it } from "vitest";
import { readRosterEntry, type RosterStore } from "../../engine/roster.js";
import type { ItemKey } from "../../engine/table.js";

function storeOf(items: Record<string, Record<string, unknown>>): RosterStore & { keys: ItemKey[] } {
  const keys: ItemKey[] = [];
  return {
    keys,
    async getItem(key) {
      keys.push(key);
      return items[`${key.pk}|${key.sk}`];
    },
  };
}

const tier1 = { name: "Ada", role: "primary", tier: 1, phoneParameterName: "/sirenus/dev/oncall/tier1" };

describe("readRosterEntry", () => {
  it("reads the entry at ROSTER / TIER#n and returns the four fields", async () => {
    const store = storeOf({ "ROSTER|TIER#1": { pk: "ROSTER", sk: "TIER#1", ...tier1 } });
    expect(await readRosterEntry(store, 1)).toEqual(tier1);
    expect(store.keys).toEqual([{ pk: "ROSTER", sk: "TIER#1" }]);
  });

  it("returns undefined when the tier has no entry", async () => {
    const store = storeOf({ "ROSTER|TIER#1": { ...tier1 } });
    expect(await readRosterEntry(store, 2)).toBeUndefined();
  });

  it("returns undefined for an incomplete or mismatched entry", async () => {
    expect(await readRosterEntry(storeOf({ "ROSTER|TIER#1": { ...tier1, name: "" } }), 1)).toBeUndefined();
    expect(await readRosterEntry(storeOf({ "ROSTER|TIER#1": { name: "Ada", role: "primary", tier: 1 } }), 1)).toBeUndefined();
    expect(await readRosterEntry(storeOf({ "ROSTER|TIER#1": { ...tier1, tier: 2 } }), 1)).toBeUndefined();
  });

  it("never returns fields beyond the four, even if a number was stored", async () => {
    const store = storeOf({ "ROSTER|TIER#1": { ...tier1, phone: "+15550100" } });
    const entry = await readRosterEntry(store, 1);
    expect(Object.keys(entry ?? {}).sort()).toEqual(["name", "phoneParameterName", "role", "tier"]);
    expect(JSON.stringify(entry)).not.toContain("+1555");
  });

  it("propagates store errors", async () => {
    const store: RosterStore = { getItem: async () => { throw new Error("boom"); } };
    await expect(readRosterEntry(store, 1)).rejects.toThrow("boom");
  });
});
