// Feature: escalation-adapter, Property 4: Mapping is deterministic
// **Validates: Requirements 1.4, 6.5, 7.1, 7.7, 12.8**
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { anyStateAlarmEventArb } from "../../support/generators";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";

describe("Feature: escalation-adapter, Property 4: Mapping is deterministic", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("gives byte-identical JSON for the same input twice, whatever the clock says", () => {
    fc.assert(
      fc.property(
        anyStateAlarmEventArb,
        fc.integer({ min: Date.UTC(2001, 0, 1), max: Date.UTC(2099, 0, 1) }),
        fc.integer({ min: Date.UTC(2001, 0, 1), max: Date.UTC(2099, 0, 1) }),
        (event, clockA, clockB) => {
          const before = JSON.stringify(event);

          vi.useFakeTimers();
          vi.setSystemTime(clockA);
          const first = JSON.stringify(toIncidentEvent(event));

          vi.setSystemTime(clockB);
          const second = JSON.stringify(toIncidentEvent(event));

          // A structurally equal copy gives the same bytes too.
          const third = JSON.stringify(toIncidentEvent(JSON.parse(before)));
          vi.useRealTimers();

          expect(second).toBe(first);
          expect(third).toBe(first);
          // The input is not mutated.
          expect(JSON.stringify(event)).toBe(before);
        },
      ),
      { numRuns: 200 },
    );
  });
});
