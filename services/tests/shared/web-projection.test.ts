import { describe, expect, it } from "vitest";
import { isValidIncidentId, projectTimelineEvent } from "../../shared/web-projection.js";

describe("projectTimelineEvent", () => {
  it("removes pk and sk and adds nothing", () => {
    const item = { pk: "inc-1", sk: "E#00000001", incidentId: "inc-1", seq: 1, type: "opened", at: "2026-01-01T00:00:00Z" };
    expect(projectTimelineEvent(item)).toEqual({ incidentId: "inc-1", seq: 1, type: "opened", at: "2026-01-01T00:00:00Z" });
  });

  it("does not change its input", () => {
    const item = { pk: "a", sk: "b", seq: 2 };
    projectTimelineEvent(item);
    expect(item).toEqual({ pk: "a", sk: "b", seq: 2 });
  });
});

describe("isValidIncidentId", () => {
  it("accepts 1 to 80 letters, digits, - and _", () => {
    expect(isValidIncidentId("inc-0abc_9")).toBe(true);
    expect(isValidIncidentId("a")).toBe(true);
    expect(isValidIncidentId("a".repeat(80))).toBe(true);
  });

  it("rejects empty, too long, other characters and non-strings", () => {
    for (const bad of ["", "a".repeat(81), "a#b", "a b", "a/b", "a\n", undefined, null, 5]) {
      expect(isValidIncidentId(bad)).toBe(false);
    }
  });
});
