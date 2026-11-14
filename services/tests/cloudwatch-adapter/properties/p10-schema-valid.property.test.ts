// Feature: escalation-adapter, Property 10: Mapped events always validate
// **Validates: Requirements 1.3, 2.1, 9.6, 10.1**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { anyStateAlarmEventArb, mappableAlarmEventArb } from "../../support/generators";
import { validateIncidentEvent } from "../../../shared/validator";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";

const SCHEMA_KEYS = new Set([
  "schemaVersion",
  "eventId",
  "action",
  "level",
  "dedupKey",
  "source",
  "summary",
  "occurredAt",
  "details",
]);

describe("Feature: escalation-adapter, Property 10: Mapped events always validate", () => {
  it("every non-skip output passes the validator with no extra keys", () => {
    fc.assert(
      fc.property(mappableAlarmEventArb, (event) => {
        const out = toIncidentEvent(event);
        if ("skip" in out) return;
        const result = validateIncidentEvent(out);
        expect(result.ok).toBe(true);
        expect(Object.keys(out).every((k) => SCHEMA_KEYS.has(k))).toBe(true);
      }),
      { numRuns: 300 },
    );
  });

  it("holds for any state: whatever is not skipped validates", () => {
    fc.assert(
      fc.property(anyStateAlarmEventArb, (event) => {
        const out = toIncidentEvent(event);
        if ("skip" in out) return;
        expect(validateIncidentEvent(out).ok).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
