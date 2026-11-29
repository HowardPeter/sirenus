/**
 * Drill wire layer properties (control-room-drill):
 * P7 errors map by `code` alone; 403 and unknown codes are `server` (9.6, 9.7),
 * P8 guards return a mapped value or a `server` error and never throw (9.1, 9.2),
 * P9 mapped values hold the wire values; `null` endReason/endRequested become absent (9.1).
 * The 401 renewal retry lives in the live DrillSource (9.8), not in drill-wire.
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  decodeRun,
  decodeRuns,
  decodeScenarios,
  mapDrillError,
} from "../../src/data/live/drill-wire";

const RUNS = { numRuns: 100 };
const KNOWN = ["busy", "alarm_active", "daily_limit", "unknown_scenario", "not_found"] as const;
const word = fc.stringMatching(/^[A-Za-z0-9 _-]{1,24}$/);
const isoTime = fc
  .integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 })
  .map((ms) => new Date(ms).toISOString());
const PHASES = ["warming", "injecting", "recovering", "done"] as const;
const REASONS = ["ended", "max_duration", "safety_alarm", "failed"] as const;

const wireRun = fc.record({
  runId: word,
  scenarioId: word,
  phase: fc.constantFrom(...PHASES),
  endReason: fc.option(fc.constantFrom(...REASONS), { nil: null }),
  phaseStartedAt: fc.record(
    {
      warming: isoTime,
      injecting: isoTime,
      recovering: isoTime,
      done: isoTime,
    },
    { requiredKeys: [] },
  ),
  endRequested: fc.option(isoTime, { nil: null }),
  latestFaultEnd: isoTime,
  pageAlarmArn: word,
  extra: fc.anything(),
});

const wireScenario = fc.record({
  id: word,
  order: fc.integer({ min: 0, max: 100 }),
  title: word,
  postmortem: fc.record({ company: word, date: word, url: word }),
  breaks: word,
  story: word,
  maxDurationSeconds: fc.integer({ min: 1, max: 7200 }),
  intro: fc.anything(),
});

describe("Feature: control-room-drill, Property 7", () => {
  it("maps by code alone; 403 and unknown or missing codes are server", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 400, max: 599 }).filter((s) => s !== 401),
        fc.oneof(
          fc.constantFrom(...KNOWN),
          fc.string().filter((s) => !(KNOWN as readonly string[]).includes(s)),
          fc.anything(),
        ),
        fc.string(),
        (status, code, message) => {
          const result = mapDrillError(status, { code, message });
          const known = (KNOWN as readonly unknown[]).includes(code);
          if (status === 403 || !known) expect(result.kind).toBe("server");
          else expect(result.kind).toBe(code);
          // the message never changes the result
          expect(mapDrillError(status, { code, message: "other" })).toEqual(result);
        },
      ),
      RUNS,
    );
  });

  it("non-object bodies are server", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 400, max: 599 }),
        fc.oneof(fc.string(), fc.integer(), fc.constant(null), fc.array(fc.anything())),
        (status, body) => {
          expect(mapDrillError(status, body).kind).toBe("server");
        },
      ),
      RUNS,
    );
  });
});

describe("Feature: control-room-drill, Property 8", () => {
  it("guards never throw and give a mapped value or a server error", () => {
    fc.assert(
      fc.property(fc.anything(), (body) => {
        for (const decode of [decodeRun, decodeRuns, decodeScenarios]) {
          const result = decode(body);
          if (result.ok) expect(result.value).toBeDefined();
          else expect(result.error.kind).toBe("server");
        }
      }),
      RUNS,
    );
  });

  it("wrong-shaped replies are server errors", () => {
    fc.assert(
      fc.property(wireRun, (r) => {
        const broken = { ...r, phase: "nope" };
        expect(decodeRun(broken).ok).toBe(false);
        expect(decodeRuns({ runs: [broken] }).ok).toBe(false);
        expect(decodeRuns({ runs: "x" }).ok).toBe(false);
        expect(decodeScenarios({}).ok).toBe(false);
      }),
      RUNS,
    );
  });
});

describe("Feature: control-room-drill, Property 9", () => {
  it("maps a Run holding the wire values, null optionals absent", () => {
    fc.assert(
      fc.property(wireRun, (r) => {
        const result = decodeRun(r);
        expect(result.ok).toBe(true);
        if (!result.ok) return;
        const v = result.value;
        expect(v.runId).toBe(r.runId);
        expect(v.scenarioId).toBe(r.scenarioId);
        expect(v.phase).toBe(r.phase);
        expect(v.latestFaultEnd).toBe(r.latestFaultEnd);
        expect(v.pageAlarmArn).toBe(r.pageAlarmArn);
        expect(v.phaseStartedAt).toEqual(r.phaseStartedAt);
        if (r.endReason === null) expect("endReason" in v).toBe(false);
        else expect(v.endReason).toBe(r.endReason);
        if (r.endRequested === null) expect("endRequested" in v).toBe(false);
        else expect(v.endRequested).toBe(r.endRequested);
      }),
      RUNS,
    );
  });

  it("maps Run lists and scenario lists in order", () => {
    fc.assert(
      fc.property(
        fc.array(wireRun, { maxLength: 5 }),
        fc.array(wireScenario, { maxLength: 5 }),
        (runs, scenarios) => {
          const mappedRuns = decodeRuns({ runs });
          expect(mappedRuns.ok && mappedRuns.value.map((x) => x.runId)).toEqual(
            runs.map((x) => x.runId),
          );
          const mapped = decodeScenarios({ scenarios });
          expect(mapped.ok).toBe(true);
          if (!mapped.ok) return;
          expect(mapped.value).toHaveLength(scenarios.length);
          mapped.value.forEach((s, i) => {
            const w = scenarios[i]!;
            expect(s).toEqual({
              id: w.id,
              order: w.order,
              title: w.title,
              postmortem: w.postmortem,
              breaks: w.breaks,
              story: w.story,
              maxDurationSeconds: w.maxDurationSeconds,
            });
          });
        },
      ),
      RUNS,
    );
  });
});
