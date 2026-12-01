/**
 * Fixture DrillSource and drill data (design "Fixture mode", requirements 11.4, 11.5).
 * Every object below is wire-shaped like the golden replies of `demo-harness/tests/golden/`
 * and goes through the wire mapper, so a shape drift fails loudly. Imported only by the
 * fixture entry and tests, never by the production entry.
 */
import type { IncidentSummary, TimelineEvent } from "../data-source";
import type { DrillResult, DrillRun, DrillScenario, DrillSource } from "../drill-source";
import { decodeRun, decodeScenarios } from "../live/drill-wire";

const ARN = "arn:aws:cloudwatch:us-east-1:000000000000:alarm:fake-page-alarm";
const T0 = "2026-11-20T10:00:00.000Z";
const T1 = "2026-11-20T10:02:00.000Z";
const T2 = "2026-11-20T10:06:00.000Z";
const T3 = "2026-11-20T10:09:00.000Z";
const FAULT_END = "2026-11-20T10:12:00.000Z";

const wireRun = (fields: Record<string, unknown>): Record<string, unknown> => ({
  runId: "run-1",
  scenarioId: "the-regex",
  endReason: null,
  endRequested: null,
  latestFaultEnd: FAULT_END,
  pageAlarmArn: ARN,
  settling: false,
  ...fields,
});

/** Wire-shaped Runs, one per state a Scenario needs. */
export const wireRuns = {
  warming: wireRun({ phase: "warming", phaseStartedAt: { warming: T0 } }),
  injecting: wireRun({ phase: "injecting", phaseStartedAt: { warming: T0, injecting: T1 } }),
  recovering: wireRun({ phase: "recovering", phaseStartedAt: { warming: T0, injecting: T1, recovering: T2 } }),
  ending: wireRun({
    phase: "injecting",
    phaseStartedAt: { warming: T0, injecting: T1 },
    endRequested: "2026-11-20T10:03:00.000Z",
  }),
  doneEnded: wireRun({
    phase: "done",
    endReason: "ended",
    phaseStartedAt: { warming: T0, recovering: T2, done: T3 },
    endRequested: "2026-11-20T10:03:00.000Z",
  }),
  /** The finished Run behind "Last drill: The Regex · Safety stop · 26/11 09:12" (fixed date, never moved). */
  doneSafety: wireRun({
    phase: "done",
    endReason: "safety_alarm",
    // Built from local clock parts so the screen reads 26/11 09:12 in any time zone.
    phaseStartedAt: {
      warming: new Date(2026, 10, 26, 9, 12).toISOString(),
      injecting: new Date(2026, 10, 26, 9, 14).toISOString(),
      recovering: new Date(2026, 10, 26, 9, 18).toISOString(),
      done: new Date(2026, 10, 26, 9, 21).toISOString(),
    },
  }),
} as const;

export const wireScenarios = {
  scenarios: [
    {
      id: "the-regex",
      order: 1,
      title: "The Regex",
      postmortem: {
        company: "Cloudflare",
        date: "2019-07-02",
        url: "https://blog.cloudflare.com/details-of-the-cloudflare-outage-on-july-2-2019",
      },
      breaks: "Checkout starts failing with 5xx all at once.",
      story:
        "In July 2019 a single new firewall rule went out to every server at once. One pattern in it made every processor on the network spin at full load, and for 27 minutes sites behind it answered with errors. A small change, shipped everywhere at the same moment.",
      intro: "Fixture intro.",
      maxDurationSeconds: 300,
      kind: "fis",
    },
    {
      id: "the-slow-morning",
      order: 2,
      title: "The Slow Morning",
      postmortem: {
        company: "Slack",
        date: "2021-01-04",
        url: "https://slack.engineering/slacks-outage-on-january-4th-2021/",
      },
      breaks: "Checkout slows down to well over a second per request.",
      story:
        "On the first working day of 2021, traffic came back all at once and part of the cloud network in the middle could not scale fast enough. First requests got slow, then they failed, and the app was down for everyone. Elastic does not mean instant.",
      intro: "Fixture intro.",
      maxDurationSeconds: 300,
      kind: "fis",
    },
  ],
};

function unwrap<T>(result: DrillResult<T>): T {
  if (!result.ok) throw new Error(`fixture data does not match the wire guard: ${result.error.kind}`);
  return result.value;
}

/** Fixture Runs and Scenarios, built through the wire mapper (11.4). */
export const fixtureDrillRuns: Readonly<Record<keyof typeof wireRuns, DrillRun>> = {
  warming: unwrap(decodeRun(wireRuns.warming)),
  injecting: unwrap(decodeRun(wireRuns.injecting)),
  recovering: unwrap(decodeRun(wireRuns.recovering)),
  ending: unwrap(decodeRun(wireRuns.ending)),
  doneEnded: unwrap(decodeRun(wireRuns.doneEnded)),
  doneSafety: unwrap(decodeRun(wireRuns.doneSafety)),
};
export const fixtureDrillScenarios: readonly DrillScenario[] = unwrap(decodeScenarios(wireScenarios));

const shiftIso = (iso: string, deltaMs: number): string => new Date(Date.parse(iso) + deltaMs).toISOString();

/** The fixture Runs moved so the current phase began 45 s before `now`, built through the wire mapper. */
export function fixtureDrillRunsAt(now: number): Readonly<Record<keyof typeof wireRuns, DrillRun>> {
  const out = {} as Record<keyof typeof wireRuns, DrillRun>;
  for (const key of Object.keys(wireRuns) as (keyof typeof wireRuns)[]) {
    const wire = wireRuns[key] as Record<string, unknown>;
    if (key === "doneSafety") {
      out[key] = unwrap(decodeRun(wire));
      continue;
    }
    const started = Object.values(wire.phaseStartedAt as Record<string, string>).map((t) => Date.parse(t));
    const delta = now - 45_000 - Math.max(...started);
    const moved = (v: unknown) => (typeof v === "string" ? shiftIso(v, delta) : v);
    out[key] = unwrap(
      decodeRun({
        ...wire,
        latestFaultEnd: moved(wire.latestFaultEnd),
        endRequested: moved(wire.endRequested),
        phaseStartedAt: Object.fromEntries(
          Object.entries(wire.phaseStartedAt as Record<string, string>).map(([k, v]) => [k, shiftIso(v, delta)]),
        ),
      }),
    );
  }
  return out;
}

/**
 * The fixed fixture clock of the state Scenarios of 11.6 to 11.13: every time below is an offset from it,
 * so the 10-minute rule and the ages are repeatable (design "Fixture mode"). Scenarios pass their own `now`.
 */
export const FIXTURE_DRILL_NOW = Date.parse("2026-11-27T10:00:00.000Z");

export type DrillStateName =
  | "starting"
  | "fault-waiting"
  | "fault-unacked"
  | "fault-acked"
  | "ended-failed-denied"
  | "ended-ok"
  | "ended-old"
  | "done-ended-settling"
  | "done-max-duration-settling";

const SEC = 1000;
const MIN = 60 * SEC;
const ago = (now: number, ms: number): string => new Date(now - ms).toISOString();

/** Wire-shaped Runs of the state Scenarios, on the clock `now` (11.6 to 11.13). */
export function wireStateRuns(now: number = FIXTURE_DRILL_NOW): Readonly<Record<DrillStateName, Record<string, unknown>>> {
  const injecting = (runId: string, warmingAgo: number, injectingAgo: number) =>
    wireRun({
      runId,
      phase: "injecting",
      phaseStartedAt: { warming: ago(now, warmingAgo), injecting: ago(now, injectingAgo) },
      latestFaultEnd: new Date(now + 8 * MIN).toISOString(),
    });
  return {
    starting: wireRun({
      runId: "run-starting",
      phase: "warming",
      phaseStartedAt: { warming: ago(now, 2 * SEC) },
      latestFaultEnd: new Date(now + 10 * MIN).toISOString(),
    }),
    "fault-waiting": injecting("run-fault-waiting", 150 * SEC, 30 * SEC),
    "fault-unacked": injecting("run-fault-unacked", 5 * MIN, 3 * MIN),
    "fault-acked": injecting("run-fault-acked", 5 * MIN, 3 * MIN),
    "ended-failed-denied": wireRun({
      runId: "run-ended-failed-denied",
      phase: "done",
      endReason: "failed",
      failure: "fault_start_denied",
      phaseStartedAt: { warming: ago(now, 63 * SEC), done: ago(now, MIN) },
      latestFaultEnd: new Date(now + 9 * MIN).toISOString(),
    }),
    "ended-ok": wireRun({
      runId: "run-ended-ok",
      phase: "done",
      endReason: "ended",
      phaseStartedAt: {
        warming: ago(now, 9 * MIN),
        injecting: ago(now, 7 * MIN),
        recovering: ago(now, 4 * MIN),
        done: ago(now, 3 * MIN),
      },
      endRequested: ago(now, 5 * MIN),
      latestFaultEnd: new Date(now + MIN).toISOString(),
    }),
    // Fault removed 10 s ago; the alarm has not returned to OK yet, so the next drill waits (`settling`).
    "done-ended-settling": wireRun({
      runId: "run-done-ended-settling",
      phase: "done",
      endReason: "ended",
      settling: true,
      phaseStartedAt: {
        warming: ago(now, 6 * MIN),
        injecting: ago(now, 6 * MIN - 3 * SEC),
        recovering: ago(now, 13 * SEC),
        done: ago(now, 10 * SEC),
      },
      endRequested: ago(now, 20 * SEC),
      latestFaultEnd: new Date(now + 3 * MIN).toISOString(),
    }),
    "done-max-duration-settling": wireRun({
      runId: "run-done-max-duration-settling",
      phase: "done",
      endReason: "max_duration",
      settling: true,
      phaseStartedAt: {
        warming: ago(now, 3 * MIN + 13 * SEC),
        injecting: ago(now, 3 * MIN + 10 * SEC),
        recovering: ago(now, 13 * SEC),
        done: ago(now, 10 * SEC),
      },
      latestFaultEnd: new Date(now - 10 * SEC).toISOString(),
    }),
    "ended-old": wireRun({
      runId: "run-ended-old",
      phase: "done",
      endReason: "failed",
      failure: "worker_error",
      phaseStartedAt: { warming: ago(now, 11 * MIN + 3 * SEC), done: ago(now, 11 * MIN) },
      latestFaultEnd: new Date(now - MIN).toISOString(),
    }),
  };
}

/** The state Runs, built through the wire mapper (11.4). */
export function fixtureStateRuns(now: number = FIXTURE_DRILL_NOW): Readonly<Record<DrillStateName, DrillRun>> {
  const wire = wireStateRuns(now);
  const out = {} as Record<DrillStateName, DrillRun>;
  for (const key of Object.keys(wire) as DrillStateName[]) out[key] = unwrap(decodeRun(wire[key]));
  return out;
}

/** An incident of a state Scenario with its timeline, in the shape the fixture incident list takes. */
export interface FixtureDrillIncident {
  readonly summary: IncidentSummary;
  readonly timeline: readonly TimelineEvent[];
}

const FIXTURE_ALARM = "arn:aws:cloudwatch:us-east-1:000000000000:alarm:fake-checkout-alarm";

function incident(
  now: number,
  id: string,
  openedAgo: number,
  summary: string,
  ack?: { agoMs: number; channel: "web" | "phone" },
): FixtureDrillIncident {
  const at = ago(now, openedAgo);
  const base = { incidentId: id } as const;
  const timeline: TimelineEvent[] = [
    { ...base, seq: 1, type: "opened", at, sourceOccurredAt: at },
    { ...base, seq: 2, type: "light_set", at: ago(now, openedAgo - SEC), lightLevel: 2 },
    { ...base, seq: 3, type: "call_requested", at: ago(now, openedAgo - 2 * SEC), tier: 1, name: "Ada", role: "primary" },
  ];
  if (ack !== undefined) {
    timeline.push({ ...base, seq: 4, type: "acked", at: ago(now, ack.agoMs), tier: 1, name: "Ada", role: "primary", channel: ack.channel });
  }
  return {
    summary: {
      ...base,
      status: "open",
      level: 2,
      lightLevel: 2,
      summary,
      occurredAt: at,
      source: { kind: "cloudwatch-alarm", ref: FIXTURE_ALARM },
    },
    timeline,
  };
}

/**
 * Incidents of the state Scenarios (design "Fixture mode"). `fault-unacked` and `fault-acked` open one after the
 * Run's `warming` start; `fault-waiting` has none; `ended-failed-denied` has an unrelated one opened before the Run.
 */
export function fixtureStateIncidents(
  now: number = FIXTURE_DRILL_NOW,
): Readonly<Partial<Record<DrillStateName, FixtureDrillIncident>>> {
  return {
    "fault-unacked": incident(now, "inc-drill-unacked", MIN, "Checkout 5xx rate above threshold"),
    "fault-acked": incident(now, "inc-drill-acked", 2 * MIN, "Checkout 5xx rate above threshold", {
      agoMs: 30 * SEC,
      channel: "phone",
    }),
    "ended-failed-denied": incident(now, "inc-unrelated-open", 30 * MIN, "Orders queue depth above threshold"),
  };
}

export interface FixtureDrillOptions {
  /** Scenario list state: a list, or "loading" (never answers), "error" (`server`). Default: the list. */
  readonly scenarios?: readonly DrillScenario[] | "loading" | "error";
  /** Runs returned by listRuns, newest first; a function is read on every call. Default: none. */
  readonly runs?: readonly DrillRun[] | (() => readonly DrillRun[]);
  /** Failure of the status read; a function is read on every call. */
  readonly runsError?: boolean | (() => boolean);
  /** Start reply. Default: a new `warming` Run. */
  readonly start?: DrillResult<DrillRun>;
  /** End reply. Default: the `ending` Run. */
  readonly end?: DrillResult<DrillRun>;
}

const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

export function createFixtureDrillSource(options: FixtureDrillOptions = {}): DrillSource {
  const scenarios = options.scenarios ?? fixtureDrillScenarios;
  return {
    async listScenarios() {
      if (scenarios === "loading") return never();
      if (scenarios === "error") return { ok: false, error: { kind: "server" } };
      return { ok: true, value: scenarios };
    },
    async listRuns({ limit }) {
      const failing = typeof options.runsError === "function" ? options.runsError() : options.runsError === true;
      if (failing) return { ok: false, error: { kind: "server" } };
      const runs = typeof options.runs === "function" ? options.runs() : (options.runs ?? []);
      return { ok: true, value: runs.slice(0, limit) };
    },
    async start() {
      return options.start ?? { ok: true, value: fixtureDrillRuns.warming };
    },
    async end() {
      return options.end ?? { ok: true, value: fixtureDrillRuns.ending };
    },
  };
}
