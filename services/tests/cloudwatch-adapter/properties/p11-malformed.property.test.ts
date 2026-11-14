// Feature: escalation-adapter, Property 11: Malformed identity never produces an event
// **Validates: Requirements 1.5, 2.4, 6.6, 12.9**
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import { captureConsole } from "../../support/console-capture";
import { mappableAlarmEventArb } from "../../support/generators";
import { validateIncidentEvent } from "../../../shared/validator";
import { createHandler } from "../../../cloudwatch-adapter/handler";
import type { Sender } from "../../../cloudwatch-adapter/sender";

type Rec = Record<string, unknown>;

/** Junk that is not a usable string. */
const nonStringArb: fc.Arbitrary<unknown> = fc.constantFrom<unknown>(null, 0, 1, true, false, {}, [], ["x"]);

const blankArb: fc.Arbitrary<string> = fc.constantFrom("", " ", "   ", "\t", "\n", " \t\n ");

function without(ev: Rec, key: string): Rec {
  const copy: Rec = { ...ev };
  delete copy[key];
  return copy;
}

/** One broken variant of a valid event. */
const malformedArb: fc.Arbitrary<Rec> = fc
  .tuple(
    mappableAlarmEventArb,
    fc.constantFrom(
      "wrong_source",
      "missing_source",
      "wrong_detail_type",
      "missing_detail_type",
      "missing_id",
      "empty_id",
      "non_string_id",
      "missing_resources",
      "empty_resources",
      "blank_arn",
      "non_string_arn",
      "non_array_resources",
      "missing_detail",
      "non_object_detail",
    ),
    fc.string({ maxLength: 20 }),
    blankArb,
    nonStringArb,
  )
  .map(([base, kind, junk, blank, nonString]): Rec => {
    const ev = base as unknown as Rec;
    switch (kind) {
      case "wrong_source":
        return { ...ev, source: junk === "aws.cloudwatch" ? "aws.ec2" : junk };
      case "missing_source":
        return without(ev, "source");
      case "wrong_detail_type":
        return { ...ev, "detail-type": junk === "CloudWatch Alarm State Change" ? "x" : junk };
      case "missing_detail_type":
        return without(ev, "detail-type");
      case "missing_id":
        return without(ev, "id");
      case "empty_id":
        return { ...ev, id: "" };
      case "non_string_id":
        return { ...ev, id: nonString };
      case "missing_resources":
        return without(ev, "resources");
      case "empty_resources":
        return { ...ev, resources: [] };
      case "blank_arn":
        return { ...ev, resources: [blank] };
      case "non_string_arn":
        return { ...ev, resources: [nonString] };
      case "non_array_resources":
        // An array here could be a valid resources list, so swap it for a plain string.
        return { ...ev, resources: Array.isArray(nonString) ? "not-an-array" : nonString };
      case "missing_detail":
        return without(ev, "detail");
      default:
        // A plain object (even empty) is a valid detail, so use only non-objects.
        return { ...ev, detail: nonString !== null && typeof nonString === "object" && !Array.isArray(nonString) ? "x" : nonString };
    }
  });

/** Expected log id: the source id when it is a non-empty string, otherwise null. */
function expectedId(ev: Rec): string | null {
  const id = ev["id"];
  return typeof id === "string" && id.length > 0 ? id.slice(0, 256) : null;
}

describe("Property 11: Malformed identity never produces an event", () => {
  it("produces no event, no send, no throw, and one error line naming the id or null", async () => {
    const send = vi.fn(async () => ({ kind: "sent" as const, status: 200, attempts: 1 }));
    const sender: Sender = { send };
    const validate = vi.fn(validateIncidentEvent);
    const handler = createHandler({ sender, validate });

    await fc.assert(
      fc.asyncProperty(malformedArb, async (ev) => {
        send.mockClear();
        validate.mockClear();
        const cap = captureConsole();
        try {
          await expect(handler(ev)).resolves.toBeUndefined();

          expect(send).not.toHaveBeenCalled();
          expect(validate).not.toHaveBeenCalled();

          const lines = cap.lines();
          expect(lines).toHaveLength(1);
          const line = lines[0];
          expect(line?.method).toBe("error");
          expect(line?.raw).not.toContain("\n");
          expect(line?.parsed?.["msg"]).toBe("incident_event_malformed");
          expect(line?.parsed?.["eventId"]).toBe(expectedId(ev));
        } finally {
          cap.restore();
        }
      }),
      { numRuns: 200 },
    );
  });
});
