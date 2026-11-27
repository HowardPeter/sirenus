import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { formatDuration, formatTime } from "../../src/format";

describe("formatDuration", () => {
  it.each([
    [0, "00:00"],
    [59, "00:59"],
    [90, "01:30"],
    [600, "10:00"],
    [3599, "59:59"],
    [3600, "1:00:00"],
    [3725, "1:02:05"],
    [-5, "00:00"],
    [Number.NaN, "00:00"],
  ])("%s s reads %s", (seconds, text) => {
    expect(formatDuration(seconds)).toBe(text);
  });

  /** P7: one format, never `Xm Ys`. Validates: Requirements 11.1 */
  it("P7: every duration is mm:ss or h:mm:ss and never Xm Ys", () => {
    fc.assert(
      fc.property(fc.double({ min: -1e6, max: 1e7, noNaN: true }), (s) => {
        const text = formatDuration(s);
        expect(text).toMatch(/^(\d+:[0-5]\d:[0-5]\d|[0-5]\d:[0-5]\d)$/);
        expect(text).not.toMatch(/\d\s?[ms]\b/);
      }),
    );
  });
});

describe("formatTime", () => {
  const now = new Date(2026, 10, 27, 12, 0, 0);

  it("shows local HH:mm:ss for today", () => {
    expect(formatTime(new Date(2026, 10, 27, 9, 5, 7).toISOString(), now)).toBe("09:05:07");
  });

  it("shows dd/MM HH:mm when not today", () => {
    expect(formatTime(new Date(2026, 10, 26, 23, 4, 59).toISOString(), now)).toBe("26/11 23:04");
  });

  it("returns the input when it is not a date", () => {
    expect(formatTime("not a date", now)).toBe("not a date");
  });
});
