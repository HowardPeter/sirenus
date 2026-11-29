import {
  GetScheduleCommand,
  UpdateScheduleCommand,
  type GetScheduleCommandOutput,
  type UpdateScheduleCommandInput,
} from "@aws-sdk/client-scheduler";

export type LoadgenState = "ENABLED" | "DISABLED";

export interface LoadgenSchedule {
  name: string;
  group: string;
}

/** The part of SchedulerClient used here; tests pass a fake. */
export interface SchedulerLike {
  send(command: GetScheduleCommand): Promise<GetScheduleCommandOutput>;
  send(command: UpdateScheduleCommand): Promise<unknown>;
}

/** Read the schedule from the environment (names in design "Configuration catalogue"). */
export function loadgenScheduleFromEnv(env: NodeJS.ProcessEnv = process.env): LoadgenSchedule {
  const name = env.LOADGEN_SCHEDULE_NAME;
  const group = env.LOADGEN_SCHEDULE_GROUP;
  if (!name || !group) throw new Error("LOADGEN_SCHEDULE_NAME and LOADGEN_SCHEDULE_GROUP are required");
  return { name, group };
}

/**
 * Turn the load gen schedule on or off. UpdateSchedule replaces the whole
 * schedule, so the current one is read and sent back with only `State` changed.
 * Setting the state it already has succeeds (3.1, 3.6).
 */
export async function setLoadgen(
  client: SchedulerLike,
  schedule: LoadgenSchedule,
  state: LoadgenState,
): Promise<void> {
  const current = await client.send(
    new GetScheduleCommand({ Name: schedule.name, GroupName: schedule.group }),
  );
  if (!current.ScheduleExpression || !current.FlexibleTimeWindow || !current.Target) {
    throw new Error(`load gen schedule ${schedule.name} is incomplete`);
  }
  const input: UpdateScheduleCommandInput = {
    Name: schedule.name,
    GroupName: schedule.group,
    ScheduleExpression: current.ScheduleExpression,
    ScheduleExpressionTimezone: current.ScheduleExpressionTimezone,
    FlexibleTimeWindow: current.FlexibleTimeWindow,
    Target: current.Target,
    Description: current.Description,
    StartDate: current.StartDate,
    EndDate: current.EndDate,
    KmsKeyArn: current.KmsKeyArn,
    ActionAfterCompletion: current.ActionAfterCompletion,
    State: state,
  };
  await client.send(new UpdateScheduleCommand(input));
}

export const loadgenOn = (c: SchedulerLike, s: LoadgenSchedule) => setLoadgen(c, s, "ENABLED");
export const loadgenOff = (c: SchedulerLike, s: LoadgenSchedule) => setLoadgen(c, s, "DISABLED");
