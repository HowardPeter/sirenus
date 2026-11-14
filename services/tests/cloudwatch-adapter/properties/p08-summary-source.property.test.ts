// Feature: escalation-adapter, Property 8: Summary source choice
// **Validates: Requirements 8.2, 8.3, 8.4, 8.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mappedStateArb, mappableAlarmEventArb, messyTextArb } from "../../support/generators";
import { cleanSummaryText } from "../../../cloudwatch-adapter/clean";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";

const RUNS = { numRuns: 200 };

/** Text that may be empty, blank, markup only, messy, or a non-string. */
const textOrJunkArb: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 5, arbitrary: messyTextArb },
  { weight: 3, arbitrary: fc.constantFrom("", " ", "\n\t ", "<>", "\u0000\u0085") },
  { weight: 1, arbitrary: fc.constantFrom<unknown>(undefined, null, 42, {}) },
);

type Cw = Record<string, unknown>;

/** Replace description, alarmName and state on a generated event. */
function withFields(base: Cw, description: unknown, alarmName: unknown, state: "ALARM" | "OK"): Cw {
  const detail = base["detail"] as Cw;
  const configuration = { ...(detail["configuration"] as Cw), description };
  const stateObj = { ...(detail["state"] as Cw), value: state };
  return { ...base, detail: { ...detail, alarmName, configuration, state: stateObj } };
}

describe("Feature: escalation-adapter, Property 8: Summary source choice", () => {
  it("summary is the cleaned description when non-empty, else the cleaned alarm name, for open and resolve", () => {
    fc.assert(
      fc.property(mappableAlarmEventArb, textOrJunkArb, textOrJunkArb, mappedStateArb, (base, desc, name, state) => {
        const cw = withFields(base, desc, name, state);
        const cleanedDesc = cleanSummaryText(desc);
        const cleanedName = cleanSummaryText(name);
        const result = toIncidentEvent(cw);

        if (cleanedDesc === "" && cleanedName === "") {
          expect(result).toEqual({ skip: "summary_empty", eventId: base["id"] });
          return;
        }
        if ("skip" in result) {
          throw new Error(`unexpected skip: ${JSON.stringify(result)}`);
        }
        expect(result.action).toBe(state === "ALARM" ? "open" : "resolve");
        expect(result.summary).toBe(cleanedDesc !== "" ? cleanedDesc : cleanedName);
      }),
      RUNS,
    );
  });

  it("open and resolve pick the same summary for the same description and name", () => {
    fc.assert(
      fc.property(mappableAlarmEventArb, textOrJunkArb, textOrJunkArb, (base, desc, name) => {
        const open = toIncidentEvent(withFields(base, desc, name, "ALARM"));
        const resolve = toIncidentEvent(withFields(base, desc, name, "OK"));
        if ("skip" in open || "skip" in resolve) {
          expect("skip" in open && "skip" in resolve).toBe(true);
          if ("skip" in open && "skip" in resolve) {
            expect(open.skip).toBe("summary_empty");
            expect(resolve.skip).toBe("summary_empty");
          }
          return;
        }
        expect(open.summary).toBe(resolve.summary);
      }),
      RUNS,
    );
  });
});
