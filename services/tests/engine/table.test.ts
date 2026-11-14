import { describe, expect, it } from "vitest";
import {
  buildEventGuardItem,
  dedupLockKey,
  eventGuardKey,
  EVENT_GUARD_TTL_SECONDS,
  incidentKey,
  rosterEntryKey,
  stepMarkerKey,
  timelineEventKey,
} from "../../engine/table";

describe("key helpers", () => {
  it("builds the keys from Data Models", () => {
    expect(incidentKey("inc-1")).toEqual({ pk: "inc-1", sk: "INCIDENT" });
    expect(stepMarkerKey("inc-1", "light_set#2")).toEqual({ pk: "inc-1", sk: "S#light_set#2" });
    expect(dedupLockKey("k")).toEqual({ pk: "KEY#k", sk: "STATE" });
    expect(eventGuardKey("e")).toEqual({ pk: "EVT#e", sk: "SEEN" });
    expect(rosterEntryKey(2)).toEqual({ pk: "ROSTER", sk: "TIER#2" });
  });

  it("zero-pads timeline sort keys so they order by sequence", () => {
    const sks = [10, 2, 1].map((n) => timelineEventKey("i", n).sk);
    expect([...sks].sort()).toEqual([
      timelineEventKey("i", 1).sk,
      timelineEventKey("i", 2).sk,
      timelineEventKey("i", 10).sk,
    ]);
    expect(timelineEventKey("i", 1).sk.startsWith("E#")).toBe(true);
  });

  it("rejects a sequence number below 1", () => {
    expect(() => timelineEventKey("i", 0)).toThrow(RangeError);
  });
});

describe("expiresAt", () => {
  it("is write time + 30 days in epoch seconds on the EVT# item", () => {
    const now = new Date("2026-01-01T00:00:00.500Z");
    const item = buildEventGuardItem("e", "inc-1", now);
    expect(item.pk).toBe("EVT#e");
    expect(item.expiresAt).toBe(Math.floor(now.getTime() / 1000) + EVENT_GUARD_TTL_SECONDS);
    expect(EVENT_GUARD_TTL_SECONDS).toBe(2_592_000);
  });

  it("is absent from every other key helper's output", () => {
    for (const key of [
      incidentKey("i"),
      timelineEventKey("i", 1),
      stepMarkerKey("i", "s"),
      dedupLockKey("k"),
      rosterEntryKey(1),
    ]) {
      expect(key).not.toHaveProperty("expiresAt");
    }
  });
});
