// Feature: escalation-adapter, Property 3: Identity fields are copied exactly
// **Validates: Requirements 2.3, 6.1, 6.2, 6.3, 6.4**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { IncidentEventV0 } from "../../../../contracts/incident-event/v0/types";
import { mappableAlarmEventArb } from "../../support/generators";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";

function withState(ev: Record<string, unknown>, value: "ALARM" | "OK"): Record<string, unknown> {
  const detail = ev["detail"] as Record<string, unknown>;
  const state = detail["state"] as Record<string, unknown>;
  return { ...ev, detail: { ...detail, state: { ...state, value } } };
}

function mapped(ev: unknown): IncidentEventV0 {
  const out = toIncidentEvent(ev);
  if ("skip" in out) throw new Error(`unexpected skip: ${JSON.stringify(out)}`);
  return out;
}

describe("Property 3: Identity fields are copied exactly", () => {
  it("copies id and resources[0] exactly, and open and resolve share dedupKey", () => {
    fc.assert(
      fc.property(mappableAlarmEventArb, (ev) => {
        const id = ev["id"] as string;
        const arn = (ev["resources"] as string[])[0];

        const open = mapped(withState(ev, "ALARM"));
        const resolve = mapped(withState(ev, "OK"));

        for (const out of [open, resolve]) {
          expect(out.schemaVersion).toBe("0");
          expect(out.eventId).toBe(id);
          expect(out.dedupKey).toBe(arn);
          expect(out.source.ref).toBe(arn);
          expect(out.source.kind).toBe("cloudwatch-alarm");
        }
        expect(open.action).toBe("open");
        expect(resolve.action).toBe("resolve");
        expect(open.dedupKey).toBe(resolve.dedupKey);
      }),
      { numRuns: 200 },
    );
  });
});
