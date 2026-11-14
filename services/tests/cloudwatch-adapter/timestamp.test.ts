import { describe, expect, it } from "vitest";
import { normalizeTimestamp } from "../../cloudwatch-adapter/timestamp.js";

describe("normalizeTimestamp", () => {
  it("normalizes +0000 (CloudWatch form) to UTC Z", () => {
    expect(normalizeTimestamp("2026-11-08T09:37:13.000+0000")).toBe("2026-11-08T09:37:13.000Z");
  });

  it("converts +0700 to the same instant in UTC", () => {
    expect(normalizeTimestamp("2026-11-08T16:37:13.000+0700")).toBe("2026-11-08T09:37:13.000Z");
  });

  it("converts -0500 to the same instant in UTC", () => {
    expect(normalizeTimestamp("2026-11-08T04:37:13.000-0500")).toBe("2026-11-08T09:37:13.000Z");
  });

  it("accepts the literal Z", () => {
    expect(normalizeTimestamp("2026-11-08T09:37:13Z")).toBe("2026-11-08T09:37:13.000Z");
  });

  it("accepts +HH:MM and -HH:MM", () => {
    expect(normalizeTimestamp("2026-11-08T16:37:13+07:00")).toBe("2026-11-08T09:37:13.000Z");
    expect(normalizeTimestamp("2026-11-08T04:37:13-05:00")).toBe("2026-11-08T09:37:13.000Z");
  });

  it("rejects an offset-less string instead of reading it in local time", () => {
    expect(normalizeTimestamp("2026-11-08T09:37:13")).toBeUndefined();
    expect(normalizeTimestamp("2026-11-08T09:37:13.000")).toBeUndefined();
  });

  it("rejects an empty string", () => {
    expect(normalizeTimestamp("")).toBeUndefined();
  });

  it.each([undefined, null, 0, 1731058633000, {}, [], true])("rejects non-string %p", (value) => {
    expect(normalizeTimestamp(value)).toBeUndefined();
  });

  it("rejects text that is not a date", () => {
    expect(normalizeTimestamp("not a date")).toBeUndefined();
    expect(normalizeTimestamp("2026-13-45T25:61:61+0000")).toBeUndefined();
  });

  it("rejects a result whose year is above 9999", () => {
    expect(normalizeTimestamp("9999-12-31T23:59:59-0500")).toBeUndefined();
  });

  it("rejects a result whose year is below 0000", () => {
    expect(normalizeTimestamp("0000-01-01T00:00:00+0100")).toBeUndefined();
  });
});
