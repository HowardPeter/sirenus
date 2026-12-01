/**
 * Drill `failure` decoding (control-room-drill):
 * P15 any `failure` value maps to a known code or absent, and the Run reply is never a `server`
 * error because of it (18.1, 18.2, 18.3).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decodeRun, decodeRuns } from "../../src/data/live/drill-wire";

const RUNS = { numRuns: 100 };
const KNOWN = ["fault_start_denied", "fault_start_failed", "worker_error"] as const;
const word = fc.stringMatching(/^[A-Za-z0-9 _-]{1,24}$/);
const isoTime = fc
  .integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 })
  .map((ms) => new Date(ms).toISOString());

const baseRun = fc.record({
  runId: word,
  scenarioId: word,
  phase: fc.constantFrom("warming", "injecting", "recovering", "done"),
  phaseStartedAt: fc.constant({}),
  latestFaultEnd: isoTime,
  pageAlarmArn: word,
});

/** A known code, any string, any value, null, or `undefined` (the key present but empty). */
const failureValue = fc.oneof(
  fc.constantFrom(...KNOWN),
  fc.string(),
  fc.anything(),
  fc.constant(null),
  fc.constant(undefined),
);

describe("Feature: control-room-drill, Property 15", () => {
  it("a Run decodes for any failure value; failure is a known code or absent", () => {
    fc.assert(
      fc.property(baseRun, failureValue, (run, failure) => {
        const result = decodeRun({ ...run, failure });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        if ((KNOWN as readonly unknown[]).includes(failure)) {
          expect(result.value.failure).toBe(failure);
        } else {
          expect("failure" in result.value).toBe(false);
        }
      }),
      RUNS,
    );
  });

  it("a Run without a failure key decodes with failure absent", () => {
    fc.assert(
      fc.property(baseRun, (run) => {
        const result = decodeRun(run);
        expect(result.ok && "failure" in result.value).toBe(false);
        expect(result.ok).toBe(true);
      }),
      RUNS,
    );
  });

  it("a Run list decodes whatever the failure values are", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(baseRun, failureValue), { maxLength: 5 }), (items) => {
        const result = decodeRuns({ runs: items.map(([r, failure]) => ({ ...r, failure })) });
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        expect(result.value).toHaveLength(items.length);
        result.value.forEach((v) => {
          if ("failure" in v) expect(KNOWN).toContain(v.failure);
        });
      }),
      RUNS,
    );
  });
});
