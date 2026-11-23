import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  LEVEL_NAMES,
  connectedLine,
  droppedLine,
  invalidLine,
  levelLine,
  levelName,
  noSignalLine,
  offlineLine,
} from "../../src/core/show.ts";

const README = new URL("../../../../contracts/device-signal/README.md", import.meta.url);
const ESC = "\u001b";
const now = new Date(2026, 10, 18, 9, 5, 7);
const msg = { incidentId: "inc-1", seq: 4 } as const;

describe("level names", () => {
  it("match the Contract README level table", () => {
    const text = readFileSync(README, "utf8");
    const rows = [...text.matchAll(/^\|\s*([0-3]) ([^|]+?)\s*\|/gm)];
    expect(rows).toHaveLength(4);
    const fromReadme = Object.fromEntries(rows.map((r) => [Number(r[1]), r[2]]));
    expect(fromReadme).toEqual(LEVEL_NAMES);
  });

  it("levelName looks up each level", () => {
    expect([0, 1, 2, 3].map((l) => levelName(l as 0 | 1 | 2 | 3))).toEqual([
      "Quiet",
      "Whisper",
      "Awake",
      "Lost control",
    ]);
  });
});

describe("levelLine (6.1)", () => {
  it("has time, level number and name, incident id and seq", () => {
    expect(levelLine({ ...msg, level: 3 }, now, false)).toBe(
      "09:05:07 level 3 Lost control incident inc-1 seq 4",
    );
  });

  it("has no escape codes when colour is off", () => {
    for (const level of [0, 1, 2, 3] as const) {
      expect(levelLine({ ...msg, level }, now, false)).not.toContain(ESC);
    }
  });

  it("adds escape codes around the level text when colour is on (6.9)", () => {
    for (const level of [0, 1, 2, 3] as const) {
      const line = levelLine({ ...msg, level }, now, true);
      expect(line).toContain(ESC);
      expect(line).toContain(`level ${level} ${LEVEL_NAMES[level]}`);
      expect(line.replace(/\u001b\[[0-9;]*m/g, "")).toBe(levelLine({ ...msg, level }, now, false));
    }
  });
});

describe("other lines carry no escape codes", () => {
  it("connected, dropped, invalid, no signal, offline", () => {
    expect(connectedLine(now)).toBe("09:05:07 connected");
    expect(droppedLine(msg, now)).toBe("09:05:07 dropped older message incident inc-1 seq 4");
    expect(invalidLine(now)).toBe("09:05:07 ignored invalid payload");
    expect(noSignalLine(now)).toBe("09:05:07 no signal");
    expect(offlineLine(now)).toBe("09:05:07 offline");
  });
});
