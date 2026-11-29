/**
 * Feature: control-room-drill, Property 4
 * Control label has the title only when the scenario is found; "Ending fault" with no time and the
 * default variant whenever `endRequested` is set in `injecting` (3.9, 16.10).
 *
 * Feature: control-room-drill, Property 16
 * Result text and alert colour follow End_Reason and `failure`; "Failed" is red only for `failed`
 * (19.1 to 19.7).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { DrillRun, DrillScenario } from "../../src/data/drill-source";
import { drillChip, resultReasonLabel, resultText } from "../../src/state/drill-cadence";
import { drillText } from "../../src/text/ui-text";

const RUNS = { numRuns: 100 };
const START_MS = 1_800_000_000_000;
const iso = (ms: number): string => new Date(ms).toISOString();

const titleArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9]{2,12}$/);
const phaseArb = fc.constantFrom("warming", "injecting", "recovering") as fc.Arbitrary<
  "warming" | "injecting" | "recovering"
>;

function scenario(id: string, title: string): DrillScenario {
  return { id, title } as DrillScenario;
}

describe("Feature: control-room-drill, Property 4", () => {
  it("the title shows only when the scenario is found", () => {
    fc.assert(
      fc.property(
        phaseArb,
        titleArb,
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 0, max: 3600 }),
        (phase, title, found, narrow, elapsed) => {
          const run: DrillRun = {
            runId: "r1",
            scenarioId: "s1",
            phase,
            phaseStartedAt: { [phase]: iso(START_MS) },
            latestFaultEnd: iso(START_MS + 3_600_000),
            pageAlarmArn: "arn:test", settling: false,
          };
          const scenarios = found ? [scenario("s1", title)] : [scenario("other", title)];
          const chip = drillChip({ run, scenarios, nowMs: START_MS + elapsed * 1000, narrow, incidents: [] });
          if (narrow) {
            expect(chip.text).not.toContain(title);
          } else {
            expect(chip.text.includes(title)).toBe(found);
          }
        },
      ),
      RUNS,
    );
  });

  it("endRequested in injecting gives 'Ending fault', no time, default variant", () => {
    fc.assert(
      fc.property(
        titleArb,
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 0, max: 7200 }),
        fc.stringMatching(/^[a-z0-9-]{1,10}$/),
        (title, found, narrow, elapsed, endRequested) => {
          const run: DrillRun = {
            runId: "r1",
            scenarioId: "s1",
            phase: "injecting",
            phaseStartedAt: { injecting: iso(START_MS) },
            endRequested,
            latestFaultEnd: iso(START_MS + 3_600_000),
            pageAlarmArn: "arn:test", settling: false,
          };
          const scenarios = found ? [scenario("s1", title)] : undefined;
          const chip = drillChip({ run, scenarios, nowMs: START_MS + elapsed * 1000, narrow, incidents: [] });
          expect(chip.filled).toBe(false);
          expect(chip.text).toContain(narrow ? drillText.chipLabels.endingFaultShort : drillText.chipLabels.endingFault);
          expect(chip.text).not.toMatch(/\d:\d\d/);
          if (!narrow) expect(chip.text.includes(title)).toBe(found);
        },
      ),
      RUNS,
    );
  });
});

describe("Feature: control-room-drill, Property 16", () => {
  const reasonArb = fc.constantFrom("ended", "max_duration", "safety_alarm", "failed") as fc.Arbitrary<
    "ended" | "max_duration" | "safety_alarm" | "failed"
  >;
  const failureArb = fc.constantFrom("fault_start_denied", "fault_start_failed", "worker_error", undefined) as fc.Arbitrary<
    DrillRun["failure"]
  >;

  it("text and colour follow End_Reason and failure", () => {
    fc.assert(
      fc.property(reasonArb, failureArb, (reason, failure) => {
        const view = resultText(reason, failure);
        if (reason === "ended") {
          expect(view).toEqual({ text: drillText.resultTexts.ended, color: undefined });
        } else if (reason === "max_duration" || reason === "safety_alarm") {
          expect(view).toEqual({ text: drillText.resultTexts[reason], color: "gray" });
        } else if (failure === "fault_start_denied") {
          expect(view).toEqual({ text: drillText.resultTexts.failedDenied, color: "red" });
        } else {
          expect(view).toEqual({ text: drillText.resultTexts.failed, color: "red" });
        }
      }),
      RUNS,
    );
  });

  it("the reason label is red only for failed", () => {
    fc.assert(
      fc.property(reasonArb, (reason) => {
        const { label, red } = resultReasonLabel(reason);
        expect(red).toBe(reason === "failed");
        expect(label).toBe(drillText.endReasons[reason]);
        if (reason === "failed") expect(label).toBe("Failed");
      }),
      RUNS,
    );
  });
});
