import { GetScheduleCommand, UpdateScheduleCommand } from "@aws-sdk/client-scheduler";
import { describe, expect, it } from "vitest";
import { loadgenOff, loadgenOn, type SchedulerLike } from "../../src/drill/loadgen-switch.js";

const schedule = { name: "loadgen", group: "default" };

function fake(initial: "ENABLED" | "DISABLED") {
  let state = initial;
  const updates: Record<string, unknown>[] = [];
  const stored = {
    ScheduleExpression: "rate(1 minute)",
    FlexibleTimeWindow: { Mode: "OFF" },
    Target: { Arn: "arn:target", RoleArn: "arn:role", Input: '{"n":1}' },
    Description: "load gen",
  };
  const client = {
    async send(cmd: unknown) {
      if (cmd instanceof GetScheduleCommand) return { ...stored, State: state };
      if (cmd instanceof UpdateScheduleCommand) {
        updates.push(cmd.input as Record<string, unknown>);
        state = cmd.input.State as typeof state;
        return {};
      }
      throw new Error("unexpected command");
    },
  } as SchedulerLike;
  return { client, updates, stored, get state() { return state; } };
}

describe("loadgen switch", () => {
  it("resends the whole schedule with only State changed", async () => {
    const f = fake("DISABLED");
    await loadgenOn(f.client, schedule);
    expect(f.state).toBe("ENABLED");
    expect(f.updates[0]).toMatchObject({
      Name: "loadgen",
      GroupName: "default",
      ScheduleExpression: f.stored.ScheduleExpression,
      FlexibleTimeWindow: f.stored.FlexibleTimeWindow,
      Target: f.stored.Target,
      Description: "load gen",
      State: "ENABLED",
    });
  });

  it("is idempotent", async () => {
    const f = fake("ENABLED");
    await loadgenOn(f.client, schedule);
    await loadgenOff(f.client, schedule);
    await loadgenOff(f.client, schedule);
    expect(f.state).toBe("DISABLED");
  });

  it("fails on an incomplete schedule", async () => {
    const client = { send: async () => ({}) } as unknown as SchedulerLike;
    await expect(loadgenOff(client, schedule)).rejects.toThrow(/incomplete/);
  });
});
