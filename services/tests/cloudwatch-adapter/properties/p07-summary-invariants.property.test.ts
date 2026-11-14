// Feature: escalation-adapter, Property 7: Summary invariants
// **Validates: Requirements 8.1, 8.6, 8.7**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { validateIncidentEvent } from "../../../shared/validator";
import { descriptionArb, longTextArb, mappableAlarmEventArb, messyTextArb } from "../../support/generators";
import { cleanSummaryText } from "../../../cloudwatch-adapter/clean";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";

const RUNS = { numRuns: 200 };

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/u;

/** Any string: generated text, messy text, long text, plus arbitrary Unicode. */
const anyTextArb: fc.Arbitrary<string> = fc.oneof(
  descriptionArb,
  messyTextArb,
  longTextArb,
  fc.string({ maxLength: 300 }),
  fc.string({ unit: "binary", maxLength: 300 }),
);

describe("Feature: escalation-adapter, Property 7: Summary invariants", () => {
  it("cleanSummaryText returns '' or a clean single-line string of 1 to 140 code points", () => {
    fc.assert(
      fc.property(anyTextArb, (raw) => {
        const out = cleanSummaryText(raw);
        if (out === "") return;
        const points = Array.from(out).length;
        expect(points).toBeGreaterThanOrEqual(1);
        expect(points).toBeLessThanOrEqual(140);
        expect(out).not.toMatch(/[<>]/u);
        expect(out).not.toMatch(CONTROL);
        expect(out).not.toMatch(/\s{2,}/u);
        expect(out).toBe(out.trim());
        expect(out).not.toMatch(/[\r\n\u2028\u2029]/u);
        // No new lone surrogate that the input did not already contain.
        if (!LONE_SURROGATE.test(raw)) {
          expect(out).not.toMatch(LONE_SURROGATE);
        }
      }),
      RUNS,
    );
  });

  it("cleanSummaryText is idempotent", () => {
    fc.assert(
      fc.property(anyTextArb, (raw) => {
        const once = cleanSummaryText(raw);
        expect(cleanSummaryText(once)).toBe(once);
      }),
      RUNS,
    );
  });

  it("cleanSummaryText returns '' for non-strings", () => {
    fc.assert(
      fc.property(fc.oneof(fc.integer(), fc.constant(null), fc.constant(undefined), fc.boolean(), fc.object()), (raw) => {
        expect(cleanSummaryText(raw)).toBe("");
      }),
      RUNS,
    );
  });

  it("every mapped event's summary passes the schema and the same invariants", () => {
    fc.assert(
      fc.property(mappableAlarmEventArb, (cw) => {
        const result = toIncidentEvent(cw);
        if ("skip" in result) return;
        const points = Array.from(result.summary).length;
        expect(points).toBeGreaterThanOrEqual(1);
        expect(points).toBeLessThanOrEqual(140);
        expect(result.summary).not.toMatch(/[<>]/u);
        expect(result.summary).not.toMatch(CONTROL);
        expect(result.summary).not.toMatch(/[\r\n\u2028\u2029]/u);
        expect(validateIncidentEvent(result).ok).toBe(true);
      }),
      RUNS,
    );
  });
});
