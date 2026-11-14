// Feature: escalation-adapter, Property 1: State maps to action and level
// **Validates: Requirements 1.1, 1.2, 2.1, 2.2, 4.1, 4.2, 4.3**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { alarmEventArb, stateValueArb } from "../../support/generators";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";

const RUNS = { numRuns: 200 };

describe("Feature: escalation-adapter, Property 1: State maps to action and level", () => {
  it("ALARM maps to open with level 2, whatever the previous state", () => {
    fc.assert(
      fc.property(alarmEventArb({ state: fc.constant("ALARM"), }), stateValueArb, (event, previous) => {
        const detail = event["detail"] as Record<string, unknown>;
        detail["previousState"] = { value: previous };
        const out = toIncidentEvent(event);
        expect(out).toMatchObject({ action: "open", level: 2 });
        expect(out).not.toHaveProperty("skip");
      }),
      RUNS,
    );
  });

  it("OK maps to resolve with no level key, whatever the previous state", () => {
    fc.assert(
      fc.property(alarmEventArb({ state: fc.constant("OK") }), stateValueArb, (event, previous) => {
        const detail = event["detail"] as Record<string, unknown>;
        detail["previousState"] = { value: previous };
        const out = toIncidentEvent(event);
        expect(out).toMatchObject({ action: "resolve" });
        expect(Object.keys(out)).not.toContain("level");
      }),
      RUNS,
    );
  });

  it("a mapped event never has level 1", () => {
    fc.assert(
      fc.property(alarmEventArb(), (event) => {
        const out = toIncidentEvent(event);
        expect("level" in out ? out.level : undefined).not.toBe(1);
      }),
      RUNS,
    );
  });
});
