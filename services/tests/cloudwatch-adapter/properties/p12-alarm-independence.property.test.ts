// Feature: escalation-adapter, Property 12: Mapping does not depend on which alarm it is
// **Validates: Requirements 16.4**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { IncidentEventV0 } from "../../../../contracts/incident-event/v0/types";
import { alarmNameArb, mappableAlarmEventArb } from "../../support/generators";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";

const DESCRIPTION = "error budget burn rate high";

// Arbitrary prefixes: empty, common styles, ARN-looking text, and generated names.
const prefixArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("", "prod-", "team/", "arn:aws:cloudwatch:", "x", "Z_", "0.", "a b "),
  alarmNameArb,
);

/** Same event, but the alarm is named `name` (alarmName and the ARN tail change together). */
function renamed(ev: Record<string, unknown>, name: string): Record<string, unknown> {
  const arn = (ev["resources"] as string[])[0] as string;
  const head = arn.slice(0, arn.indexOf(":alarm:") + ":alarm:".length);
  const detail = ev["detail"] as Record<string, unknown>;
  const configuration = detail["configuration"] as Record<string, unknown>;
  return {
    ...ev,
    resources: [head + name],
    detail: {
      ...detail,
      alarmName: name,
      configuration: { ...configuration, description: DESCRIPTION },
    },
  };
}

function mapped(ev: unknown): IncidentEventV0 {
  const out = toIncidentEvent(ev);
  if ("skip" in out) throw new Error(`unexpected skip: ${JSON.stringify(out)}`);
  return out;
}

describe("Property 12: Mapping does not depend on which alarm it is", () => {
  it("any alarm name or prefix maps the same way; only name-derived fields differ", () => {
    fc.assert(
      fc.property(mappableAlarmEventArb, alarmNameArb, prefixArb, (ev, base, prefix) => {
        const a = renamed(ev, base);
        const b = renamed(ev, prefix + base);

        const outA = mapped(a);
        const outB = mapped(b);

        // Never filtered: both map, to the same action and level.
        expect(outB.action).toBe(outA.action);
        expect("level" in outB ? outB.level : undefined).toBe("level" in outA ? outA.level : undefined);

        // The output depends only on documented inputs: swapping the name-derived
        // fields of A for B's name and ARN gives exactly B.
        const arnB = (b["resources"] as string[])[0] as string;
        const expected = {
          ...outA,
          dedupKey: arnB,
          source: { ...outA.source, ref: arnB },
          details: { ...outA.details, alarmName: prefix + base },
        };
        expect(outB).toEqual(expected);
      }),
      { numRuns: 200 },
    );
  });
});
