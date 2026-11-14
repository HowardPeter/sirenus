// Feature: escalation-adapter, Property 2: Other states are skipped and never sent
// **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 5.1, 5.2, 5.3**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureConsole, type ConsoleCapture } from "../../support/console-capture";
import { alarmEventArb } from "../../support/generators";
import { createHandler } from "../../../cloudwatch-adapter/handler";
import type { Sender } from "../../../cloudwatch-adapter/sender";

const RUNS = { numRuns: 200 };

/** Marker for "the value is absent from the event". */
const ABSENT = Symbol("absent");

/** Anything that is not exactly the string ALARM or OK. */
const otherStateArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom<unknown>(
    "INSUFFICIENT_DATA",
    "alarm",
    "ok",
    "Alarm",
    "Ok",
    "insufficient_data",
    " ALARM",
    "OK ",
    "ALARM\n",
    "",
    "UNKNOWN",
    null,
    0,
    1,
    true,
    false,
    {},
    [],
    ["ALARM"],
    ABSENT,
  ),
  fc.string({ maxLength: 20 }).filter((s) => s !== "ALARM" && s !== "OK"),
  fc.string({ minLength: 300, maxLength: 400 }).filter((s) => s !== "ALARM" && s !== "OK"),
);

/** Previous state: string, non-string, or missing. */
const previousArb: fc.Arbitrary<unknown> = fc.oneof(
  fc.constantFrom<unknown>("OK", "ALARM", "INSUFFICIENT_DATA", "", null, 5, {}, ABSENT),
  fc.string({ maxLength: 20 }),
);

const expectedMarker = (value: unknown): string | null =>
  typeof value === "string" ? value.slice(0, 256) : null;

describe("Feature: escalation-adapter, Property 2: Other states are skipped and never sent", () => {
  let capture: ConsoleCapture;

  beforeEach(() => {
    capture = captureConsole();
  });
  afterEach(() => {
    capture.restore();
  });

  it("sends nothing, does not throw, and logs exactly one alarm_state_ignored line", async () => {
    await fc.assert(
      fc.asyncProperty(alarmEventArb(), otherStateArb, previousArb, async (event, state, previous) => {
        capture.clear();
        const detail = event["detail"] as Record<string, unknown>;
        const stateObj = { ...((detail["state"] as Record<string, unknown> | undefined) ?? {}) };
        if (state === ABSENT) delete stateObj["value"];
        else stateObj["value"] = state;
        detail["state"] = stateObj;
        if (previous === ABSENT) delete detail["previousState"];
        else detail["previousState"] = { value: previous };

        const send = vi.fn();
        const validate = vi.fn();
        const handler = createHandler({ sender: { send } as unknown as Sender, validate });

        await expect(handler(event)).resolves.toBeUndefined();

        expect(send).not.toHaveBeenCalled();
        expect(validate).not.toHaveBeenCalled();

        const lines = capture.lines();
        expect(lines).toHaveLength(1);
        const line = lines[0]!;
        expect(line.method).toBe("log");
        expect(line.parsed?.["msg"]).toBe("alarm_state_ignored");
        expect(Object.keys(line.parsed ?? {}).sort()).toEqual(
          ["alarmName", "eventId", "msg", "previousState", "state"].sort(),
        );
        expect(line.parsed?.["eventId"]).toBe(event["id"]);
        expect(line.parsed?.["alarmName"]).toBe(detail["alarmName"]);
        expect(line.parsed?.["state"]).toBe(expectedMarker(state === ABSENT ? undefined : state));
        expect(line.parsed?.["previousState"]).toBe(
          expectedMarker(previous === ABSENT ? undefined : previous),
        );
      }),
      RUNS,
    );
  });
});
