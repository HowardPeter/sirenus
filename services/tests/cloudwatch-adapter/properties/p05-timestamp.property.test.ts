// Feature: escalation-adapter, Property 5: Timestamp normalization preserves the instant
// **Validates: Requirements 7.2, 7.3, 7.4**
import fc from "fast-check";
import { describe, it, expect } from "vitest";
import { normalizeTimestamp } from "../../../cloudwatch-adapter/timestamp.js";

const RUNS = 200;
const OCCURRED_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
// Anything of this shape carries an explicit offset (with or without the colon).
const WITH_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})$/;

// Keep the local wall clock inside years 0001 to 9998 whatever offset is applied.
const MIN_MS = Date.parse("0001-01-03T00:00:00.000Z");
const MAX_MS = Date.parse("9998-12-29T00:00:00.000Z");

const pad = (n: number, w = 2): string => String(n).padStart(w, "0");

type Form = "+HHMM" | "+HH:MM" | "Z";

/** Offsets from -1200 to +1400 in whole minutes; "Z" is only used for +0000. */
const offsetMinutesArb = fc.integer({ min: -12 * 60, max: 14 * 60 });

function format(epochMs: number, offsetMin: number, form: Form, withMillis: boolean): string {
  const d = new Date(epochMs + offsetMin * 60_000);
  const base =
    `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` +
    `T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
  const frac = withMillis ? `.${pad(d.getUTCMilliseconds(), 3)}` : "";
  const abs = Math.abs(offsetMin);
  const hh = pad(Math.floor(abs / 60));
  const mm = pad(abs % 60);
  const sign = offsetMin < 0 ? "-" : "+";
  const suffix = form === "Z" ? "Z" : form === "+HHMM" ? `${sign}${hh}${mm}` : `${sign}${hh}:${mm}`;
  return base + frac + suffix;
}

const sampleArb = fc
  .tuple(
    fc.integer({ min: MIN_MS, max: MAX_MS }),
    offsetMinutesArb,
    fc.constantFrom<Form>("+HHMM", "+HH:MM", "Z"),
    fc.boolean(),
  )
  .map(([epochMs, rawOffset, form, withMillis]) => {
    const offsetMin = form === "Z" ? 0 : rawOffset;
    const instant = withMillis ? epochMs : Math.floor(epochMs / 1000) * 1000;
    return { text: format(instant, offsetMin, form, withMillis), instant };
  });

/** Valid-looking date-times with no offset at all. */
const offsetLessArb = fc
  .integer({ min: MIN_MS, max: MAX_MS })
  .map((ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, ""));

/** Arbitrary text, with a few near misses, that has no explicit offset date-time shape. */
const notTimestampArb = fc.oneof(
  offsetLessArb,
  offsetLessArb.map((s) => s.slice(0, 10)),
  fc.string({ maxLength: 40 }),
  fc.constantFrom("", " ", "not a date", "2026-11-03T08:15:30"),
).filter((s) => !WITH_OFFSET.test(s));

describe("Property 5: Timestamp normalization preserves the instant", () => {
  it("returns a Z-suffixed schema-shaped string for the exact same instant", () => {
    fc.assert(
      fc.property(sampleArb, ({ text, instant }) => {
        const out = normalizeTimestamp(text);
        expect(out).toBeDefined();
        expect(out!.endsWith("Z")).toBe(true);
        expect(OCCURRED_AT_PATTERN.test(out!)).toBe(true);
        expect(Date.parse(out!) - instant).toBe(0);
        expect(Date.parse(out!) - Date.parse(text.replace(/([+-]\d{2})(\d{2})$/, "$1:$2"))).toBe(0);
      }),
      { numRuns: RUNS },
    );
  });

  it("returns undefined for strings that are not ISO-8601 date-times with an explicit offset", () => {
    fc.assert(
      fc.property(notTimestampArb, (text) => {
        expect(normalizeTimestamp(text)).toBeUndefined();
      }),
      { numRuns: RUNS },
    );
  });
});
