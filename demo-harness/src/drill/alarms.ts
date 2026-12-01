import { CloudWatchClient, DescribeAlarmsCommand, SetAlarmStateCommand } from "@aws-sdk/client-cloudwatch";

export type AlarmState = "OK" | "ALARM" | "INSUFFICIENT_DATA";

/** The one call this module needs; a fake can stand in for the client in tests. */
export interface AlarmReader {
  send(command: DescribeAlarmsCommand): Promise<{
    MetricAlarms?: { AlarmName?: string; StateValue?: string }[];
    CompositeAlarms?: { AlarmName?: string; StateValue?: string }[];
  }>;
}

let defaultClient: CloudWatchClient | undefined;

function client(): AlarmReader {
  defaultClient ??= new CloudWatchClient({});
  return defaultClient as unknown as AlarmReader;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`missing env ${name}`);
  return value;
}

/**
 * Current state of one alarm, metric or composite. Throws when the alarm does not exist
 * or reports an unknown state, so a misconfigured name fails the step instead of reading as OK.
 */
export async function getAlarmState(alarmName: string, reader: AlarmReader = client()): Promise<AlarmState> {
  const res = await reader.send(
    new DescribeAlarmsCommand({
      AlarmNames: [alarmName],
      AlarmTypes: ["CompositeAlarm", "MetricAlarm"],
    }),
  );
  const alarm =
    res.CompositeAlarms?.find((a) => a.AlarmName === alarmName) ??
    res.MetricAlarms?.find((a) => a.AlarmName === alarmName);
  if (!alarm) throw new Error(`alarm not found: ${alarmName}`);
  const state = alarm.StateValue;
  if (state !== "OK" && state !== "ALARM" && state !== "INSUFFICIENT_DATA") {
    throw new Error(`alarm ${alarmName} has unknown state`);
  }
  return state;
}

/** True when the alarm is in ALARM. OK and INSUFFICIENT_DATA both count as not alarming. */
export async function isInAlarm(alarmName: string, reader?: AlarmReader): Promise<boolean> {
  return (await getAlarmState(alarmName, reader)) === "ALARM";
}

export interface PageAlarm {
  name: string;
  arn: string;
}

/**
 * Parse `PAGE_ALARMS`: a JSON map of key (`errors`, `latency`) to `{name, arn}`.
 * A missing, empty or malformed value throws, so it is a config error.
 */
export function parsePageAlarms(raw: string | undefined = process.env.PAGE_ALARMS): Record<string, PageAlarm> {
  if (!raw) throw new Error("missing env PAGE_ALARMS");
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    throw new Error("PAGE_ALARMS is not valid JSON");
  }
  if (typeof v !== "object" || v === null || Array.isArray(v) || Object.keys(v).length === 0) {
    throw new Error("PAGE_ALARMS must be a non-empty object");
  }
  const out: Record<string, PageAlarm> = {};
  for (const [key, a] of Object.entries(v)) {
    const { name, arn } = (a ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || name === "" || typeof arn !== "string" || arn === "") {
      throw new Error(`PAGE_ALARMS.${key} needs a name and an arn`);
    }
    out[key] = { name, arn };
  }
  return out;
}

/** Every scenario's `pageAlarm` must be a key of `alarms`, or it is a config error. */
export function checkScenarioAlarms(scenarios: readonly { id: string; pageAlarm: string }[], alarms: Record<string, PageAlarm>): void {
  for (const s of scenarios) {
    if (!(s.pageAlarm in alarms)) throw new Error(`scenario ${s.id}: pageAlarm ${s.pageAlarm} is not in PAGE_ALARMS`);
  }
}

/**
 * State of every page alarm (composite alarms) in one call, by key. An alarm missing from the
 * reply, or in an unknown state, throws.
 */
export async function getPageAlarmStates(
  alarms: Record<string, PageAlarm>,
  reader: AlarmReader = client(),
): Promise<Record<string, AlarmState>> {
  const names = Object.values(alarms).map((a) => a.name);
  const res = await reader.send(new DescribeAlarmsCommand({ AlarmNames: names, AlarmTypes: ["CompositeAlarm"] }));
  const out: Record<string, AlarmState> = {};
  for (const [key, a] of Object.entries(alarms)) {
    const found = res.CompositeAlarms?.find((c) => c.AlarmName === a.name);
    if (!found) throw new Error(`alarm not found: ${a.name}`);
    const state = found.StateValue;
    if (state !== "OK" && state !== "ALARM" && state !== "INSUFFICIENT_DATA") {
      throw new Error(`alarm ${a.name} has unknown state`);
    }
    out[key] = state;
  }
  return out;
}

/** Safety alarm named by `SAFETY_ALARM_NAME`. */
export function getSafetyAlarmState(reader?: AlarmReader): Promise<AlarmState> {
  return getAlarmState(requireEnv("SAFETY_ALARM_NAME"), reader);
}

/**
 * Fast settle (owner request, demo only): once the drill removed its fault, set the scenario's
 * page alarm (a composite) to OK at once instead of waiting minutes for the metric windows to
 * clear. The core then gets the normal OK event and closes the incident. The child alarms keep
 * their real state; the composite re-evaluates on their next change, and with the fault gone
 * that change is towards OK.
 */
export async function setPageAlarmOk(
  alarmName: string,
  runId: string,
  sender: { send(command: SetAlarmStateCommand): Promise<unknown> } = client() as unknown as {
    send(command: SetAlarmStateCommand): Promise<unknown>;
  },
): Promise<void> {
  await sender.send(
    new SetAlarmStateCommand({
      AlarmName: alarmName,
      StateValue: "OK",
      StateReason: `Sirenus drill ${runId} removed its fault (fast settle).`,
    }),
  );
}
