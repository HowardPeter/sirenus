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
  /** Metric alarms in the composite's rule (may be empty: then re-arm does nothing). */
  children: { name: string; arn: string }[];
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
    const { name, arn, children = [] } = (a ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || name === "" || typeof arn !== "string" || arn === "") {
      throw new Error(`PAGE_ALARMS.${key} needs a name and an arn`);
    }
    const valid =
      Array.isArray(children) &&
      children.every((c) => {
        const { name: n, arn: r } = (c ?? {}) as Record<string, unknown>;
        return typeof n === "string" && n !== "" && typeof r === "string" && r !== "";
      });
    if (!valid) throw new Error(`PAGE_ALARMS.${key}.children must be a list of {name, arn}`);
    out[key] = { name, arn, children: (children as { name: string; arn: string }[]).map((c) => ({ name: c.name, arn: c.arn })) };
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

/**
 * Re-arm (demo only), called when a drill turns its fault on. A composite alarm re-evaluates only
 * when one of its children changes state. Fast settle sets the composite to OK while its children
 * may still be in ALARM (the burn windows hold the last run's errors for minutes). If the next run
 * starts then, the children stay in ALARM, never change, and the composite never pages: the run
 * waits until max duration. So: if the composite is not in ALARM and a child is, set that child
 * to OK. CloudWatch re-evaluates it on its next period from the real metrics; with the fault on it
 * goes back to ALARM, and that change makes the composite page. Returns the children it reset.
 */
export async function rearmPageAlarm(
  alarm: PageAlarm,
  runId: string,
  cw: {
    send(command: DescribeAlarmsCommand | SetAlarmStateCommand): Promise<unknown>;
  } = client() as unknown as { send(command: DescribeAlarmsCommand | SetAlarmStateCommand): Promise<unknown> },
): Promise<string[]> {
  if (alarm.children.length === 0) return [];
  const res = (await cw.send(
    new DescribeAlarmsCommand({
      AlarmNames: [alarm.name, ...alarm.children.map((c) => c.name)],
      AlarmTypes: ["CompositeAlarm", "MetricAlarm"],
    }),
  )) as Awaited<ReturnType<AlarmReader["send"]>>;
  const composite = res.CompositeAlarms?.find((a) => a.AlarmName === alarm.name);
  if (!composite) throw new Error(`alarm not found: ${alarm.name}`);
  if (composite.StateValue === "ALARM") return [];
  const stale = alarm.children
    .map((c) => c.name)
    .filter((n) => res.MetricAlarms?.find((m) => m.AlarmName === n)?.StateValue === "ALARM");
  for (const name of stale) {
    await cw.send(
      new SetAlarmStateCommand({
        AlarmName: name,
        StateValue: "OK",
        StateReason: `Sirenus drill ${runId} re-armed it (still in ALARM from an earlier run, page alarm OK).`,
      }),
    );
  }
  return stale;
}
