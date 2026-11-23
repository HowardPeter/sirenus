import { describe, expect, it } from "vitest";
import type { DeviceSignalV0 } from "../../../../contracts/device-signal/v0/types.ts";
import {
  dropLine,
  emptyPairs,
  formatReceivedAt,
  invalidLine,
  levelLine,
  markPair,
  noSignalLine,
  offlineLine,
  readyLine,
} from "../../src/core/lines.ts";

const msg: DeviceSignalV0 = {
  schemaVersion: "0",
  level: 2,
  incidentId: "inc-1",
  seq: 3,
  at: "2026-11-19T08:15:42.317Z",
};

const NOW = Date.UTC(2026, 10, 19, 8, 15, 43, 5);

describe("probe lines", () => {
  it("ready line carries the thing name (7.2)", () => {
    expect(JSON.parse(readyLine("sirenus-dev-sim-1"))).toEqual({
      event: "ready",
      thing: "sirenus-dev-sim-1",
    });
  });

  it("level line has exactly the seven fields (7.3)", () => {
    const obj = JSON.parse(levelLine(msg, false, NOW));
    expect(Object.keys(obj).sort()).toEqual(
      ["at", "event", "incidentId", "level", "receivedAt", "retained", "seq"].sort(),
    );
    expect(obj.event).toBe("level");
    expect(obj.incidentId).toBe("inc-1");
    expect(obj.level).toBe(2);
    expect(obj.seq).toBe(3);
  });

  it("level line does not leak extra message fields (7.3)", () => {
    const extra = { ...msg, calmMode: true } as unknown as DeviceSignalV0;
    const obj = JSON.parse(levelLine(extra, false, NOW));
    expect(obj).not.toHaveProperty("calmMode");
    expect(obj).not.toHaveProperty("schemaVersion");
  });

  it("copies at from the message (7.5)", () => {
    expect(JSON.parse(levelLine(msg, false, NOW)).at).toBe(msg.at);
  });

  it("retained is a JSON boolean equal to the flag (7.6)", () => {
    expect(JSON.parse(levelLine(msg, true, NOW)).retained).toBe(true);
    expect(JSON.parse(levelLine(msg, false, NOW)).retained).toBe(false);
  });

  it("receivedAt is ISO UTC with milliseconds and Z (7.7)", () => {
    const obj = JSON.parse(levelLine(msg, false, NOW));
    expect(obj.receivedAt).toBe("2026-11-19T08:15:43.005Z");
    expect(obj.receivedAt).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(formatReceivedAt(0)).toBe("1970-01-01T00:00:00.000Z");
  });

  it("drop line has event, incidentId, level and seq (8.1)", () => {
    expect(JSON.parse(dropLine(msg))).toEqual({
      event: "drop",
      incidentId: "inc-1",
      level: 2,
      seq: 3,
    });
  });

  it("invalid, no-signal and offline lines (8.2, 8.3, 8.4)", () => {
    expect(invalidLine()).toBe('{"event":"invalid"}');
    expect(noSignalLine()).toBe('{"event":"no-signal"}');
    expect(offlineLine()).toBe('{"event":"offline"}');
  });

  it("lines are single-line with no newline", () => {
    for (const l of [
      readyLine("t"),
      levelLine(msg, false, NOW),
      dropLine(msg),
      invalidLine(),
      noSignalLine(),
      offlineLine(),
    ]) {
      expect(l).not.toContain("\n");
    }
  });
});

describe("pair dedup (7.3, 7.4)", () => {
  it("first application of a pair is new, repeat is not", () => {
    const a = markPair(emptyPairs, msg);
    expect(a.isNew).toBe(true);
    const again: DeviceSignalV0 = { ...msg, seq: 4 };
    const b = markPair(a.seen, again);
    expect(b.isNew).toBe(false);
  });

  it("a different level or incident is a new pair", () => {
    const a = markPair(emptyPairs, msg);
    expect(markPair(a.seen, { incidentId: "inc-1", level: 3 }).isNew).toBe(true);
    expect(markPair(a.seen, { incidentId: "inc-2", level: 2 }).isNew).toBe(true);
  });

  it("does not mutate the input set", () => {
    markPair(emptyPairs, msg);
    expect(emptyPairs.size).toBe(0);
  });

  it("ids that could collide under naive joining stay distinct", () => {
    const a = markPair(emptyPairs, { incidentId: "a:1", level: 2 });
    expect(markPair(a.seen, { incidentId: "a", level: 1 }).isNew).toBe(true);
  });
});
