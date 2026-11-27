import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { RECONNECT_STEPS_MS, reconnectDelayMs } from "../../src/data/live/socket";

/**
 * Property 14: The delay is the fixed step for the attempt count and repeats the last step.
 * **Validates: Requirements 10.4**
 */

const FIXED_STEPS = [1000, 2000, 5000, 10000, 30000];

describe("reconnect delay (P14)", () => {
  it("uses the fixed steps 1, 2, 5, 10, 30 s", () => {
    expect([...RECONNECT_STEPS_MS]).toEqual(FIXED_STEPS);
  });

  it("is the step at the attempt index within the steps", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: FIXED_STEPS.length - 1 }), (attempt) => {
        expect(reconnectDelayMs(attempt)).toBe(FIXED_STEPS[attempt]);
      }),
    );
  });

  it("repeats the last step for any attempt beyond the steps", () => {
    fc.assert(
      fc.property(fc.integer({ min: FIXED_STEPS.length - 1, max: 1_000_000 }), (attempt) => {
        expect(reconnectDelayMs(attempt)).toBe(30000);
      }),
    );
  });

  it("is deterministic: the same attempt always gives the same delay", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 1_000_000 }), (attempt) => {
        expect(reconnectDelayMs(attempt)).toBe(reconnectDelayMs(attempt));
      }),
    );
  });
});
