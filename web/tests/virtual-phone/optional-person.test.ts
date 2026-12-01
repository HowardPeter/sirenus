import { describe, expect, it } from "vitest";
import type { TimelineEvent } from "../../src/data/data-source";
import { createForwardFilter, deriveCurrentCall } from "../../src/virtual-phone/call-event";

/**
 * `name` and `role` are written only when non-empty strings, so the phone parser (which rejects
 * empty or non-string values) accepts the message. Asserted on keys and types, not by importing web/virtual.
 */
const base = { incidentId: "inc-a", at: "2026-11-20T10:00:00.000Z", tier: 1 as const };

function callRequested(person: Record<string, unknown>): TimelineEvent {
  return { type: "call_requested", seq: 1, ...base, ...person } as unknown as TimelineEvent;
}

function expectAcceptable(fields: Record<string, unknown>): void {
  for (const key of ["name", "role"]) {
    if (key in fields) {
      expect(typeof fields[key]).toBe("string");
      expect((fields[key] as string).length).toBeGreaterThan(0);
    }
  }
}

describe("optional name and role", () => {
  const cases: Array<[string, Record<string, unknown>, string[]]> = [
    ["empty name and role", { name: "", role: "" }, []],
    ["missing name and role", {}, []],
    ["undefined name, set role", { name: undefined, role: "primary" }, ["role"]],
    ["set name, empty role", { name: "Ana", role: "" }, ["name"]],
    ["both set", { name: "Ana", role: "primary" }, ["name", "role"]],
  ];

  it.each(cases)("forward message with %s", (_label, person, keys) => {
    const message = createForwardFilter()(callRequested(person))!;
    expectAcceptable(message as unknown as Record<string, unknown>);
    expect(["name", "role"].filter((k) => k in message)).toEqual(keys);
  });

  it.each(cases)("Current_Call with %s", (_label, person, keys) => {
    const call = deriveCurrentCall([[callRequested(person)]])!;
    expectAcceptable(call as unknown as Record<string, unknown>);
    expect(["name", "role"].filter((k) => k in call)).toEqual(keys);
  });
});
