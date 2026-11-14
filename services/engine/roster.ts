// Roster reader, see design.md "Data Models" (roster entry) and requirements 8.1 to 8.4.
import { rosterEntryKey, type ItemKey, type RosterEntryItem, type Tier } from "./table.js";

/** What the reader needs from the table: one consistent get by key. */
export interface RosterStore {
  getItem(key: ItemKey): Promise<Readonly<Record<string, unknown>> | undefined>;
}

/** One on-call entry. Holds the name of the phone parameter, never the number. */
export interface RosterEntry {
  readonly name: string;
  readonly role: string;
  readonly tier: Tier;
  readonly phoneParameterName: string;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Reads the entry for a tier. A missing item, or one that lacks a field or
 * names another tier, is "no entry" (8.4). Only the four known fields are
 * copied, so nothing else stored on the item can leak to a caller (8.2).
 * Store errors propagate.
 */
export async function readRosterEntry(
  store: RosterStore,
  tier: Tier,
): Promise<RosterEntry | undefined> {
  const item = (await store.getItem(rosterEntryKey(tier))) as Partial<RosterEntryItem> | undefined;
  if (item === undefined) return undefined;
  const { name, role, phoneParameterName } = item;
  if (
    item.tier !== tier ||
    !isNonEmptyString(name) ||
    !isNonEmptyString(role) ||
    !isNonEmptyString(phoneParameterName)
  ) {
    return undefined;
  }
  return { name, role, tier, phoneParameterName };
}
