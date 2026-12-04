import { DescribeAlarmsCommand, SetAlarmStateCommand } from "@aws-sdk/client-cloudwatch";
import { describe, expect, it } from "vitest";
import { parsePageAlarms, rearmPageAlarm, type PageAlarm } from "../../src/drill/alarms.js";

const PAGE: PageAlarm = {
  name: "page-errors",
  arn: "arn:page",
  children: [
    { name: "burn-long", arn: "arn:long" },
    { name: "burn-short", arn: "arn:short" },
  ],
};

function fakeCw(composite: string, children: Record<string, string>) {
  const set: string[] = [];
  return {
    set,
    async send(cmd: DescribeAlarmsCommand | SetAlarmStateCommand): Promise<unknown> {
      if (cmd instanceof SetAlarmStateCommand) {
        expect(cmd.input.StateValue).toBe("OK");
        set.push(cmd.input.AlarmName!);
        return {};
      }
      return {
        CompositeAlarms: [{ AlarmName: "page-errors", StateValue: composite }],
        MetricAlarms: Object.entries(children).map(([AlarmName, StateValue]) => ({ AlarmName, StateValue })),
      };
    },
  };
}

describe("rearmPageAlarm", () => {
  it("resets children stuck in ALARM under an OK composite (left by fast settle)", async () => {
    const cw = fakeCw("OK", { "burn-long": "ALARM", "burn-short": "ALARM" });
    expect(await rearmPageAlarm(PAGE, "run-1", cw)).toEqual(["burn-long", "burn-short"]);
    expect(cw.set).toEqual(["burn-long", "burn-short"]);
  });

  it("resets only the children in ALARM", async () => {
    const cw = fakeCw("OK", { "burn-long": "ALARM", "burn-short": "OK" });
    expect(await rearmPageAlarm(PAGE, "run-1", cw)).toEqual(["burn-long"]);
  });

  it("does nothing when the composite is already in ALARM", async () => {
    const cw = fakeCw("ALARM", { "burn-long": "ALARM", "burn-short": "ALARM" });
    expect(await rearmPageAlarm(PAGE, "run-1", cw)).toEqual([]);
    expect(cw.set).toEqual([]);
  });

  it("does nothing when every child is OK", async () => {
    const cw = fakeCw("OK", { "burn-long": "OK", "burn-short": "INSUFFICIENT_DATA" });
    expect(await rearmPageAlarm(PAGE, "run-1", cw)).toEqual([]);
  });

  it("does not call CloudWatch when there are no children", async () => {
    const cw = fakeCw("OK", {});
    let calls = 0;
    const counting = { send: async (c: DescribeAlarmsCommand | SetAlarmStateCommand) => (calls++, cw.send(c)) };
    expect(await rearmPageAlarm({ ...PAGE, children: [] }, "run-1", counting)).toEqual([]);
    expect(calls).toBe(0);
  });
});

describe("parsePageAlarms children", () => {
  it("defaults children to an empty list", () => {
    expect(parsePageAlarms(JSON.stringify({ errors: { name: "n", arn: "a" } }))).toEqual({
      errors: { name: "n", arn: "a", children: [] },
    });
  });

  it("reads children", () => {
    const raw = JSON.stringify({ errors: { name: "n", arn: "a", children: [{ name: "c", arn: "ca" }] } });
    expect(parsePageAlarms(raw).errors!.children).toEqual([{ name: "c", arn: "ca" }]);
  });

  it("rejects a malformed child", () => {
    const raw = JSON.stringify({ errors: { name: "n", arn: "a", children: [{ name: "c" }] } });
    expect(() => parsePageAlarms(raw)).toThrow(/children/);
  });
});
