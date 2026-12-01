/**
 * Fixture Scenarios (design "Fixture mode", requirements 12.2 to 12.4).
 * Every value starts as a golden reply of `services/tests/golden/`, decoded by the live mapper, so a
 * wire change breaks the fixture tests first. Times are moved so the Scenario starts at `now`.
 * Nothing here is random: the `live` script runs on fixed delays.
 */
import contextNoLogsGolden from "../../../../services/tests/golden/web-context-no-logs.json";
import contextOkGolden from "../../../../services/tests/golden/web-context-ok.json";
import contextOtherGolden from "../../../../services/tests/golden/web-context-other-account.json";
import contextThrottledGolden from "../../../../services/tests/golden/web-context-throttled.json";
import incidentGolden from "../../../../services/tests/golden/web-read-incident.json";
import listGolden from "../../../../services/tests/golden/web-read-list.json";
import reviewEmptyGolden from "../../../../services/tests/golden/web-read-review-empty.json";
import reviewGolden from "../../../../services/tests/golden/web-read-review.json";
import type { ContextReply, DataResult, IncidentSummary, Review, ReviewItem, TimelineEvent } from "../data-source";
import type { DrillInitialOpen } from "../../app/drill-state";
import type { DrillRun, DrillSource } from "../drill-source";
import type { DrillConfigState } from "../live/drill-config";
import { decodeContext, decodeIncident, decodeList, decodeReview } from "../live/wire";
import {
  createFixtureDrillSource,
  fixtureDrillRunsAt,
  fixtureDrillScenarios,
  fixtureStateIncidents,
  fixtureStateRuns,
  type DrillStateName,
} from "./drill-fixture";
import { createFixtureDataSource, type FixtureDataSource } from "./index";

export const SCENARIOS = [
  "quiet",
  "level2-waiting",
  "level2-acked",
  "level3",
  "tier2-zero",
  "offline",
  "context-partial",
  "context-no-logs",
  "context-other-account",
  "review-empty",
  "review-many",
  "demo-user",
  "load-error",
  "incident-empty",
  "incident-not-found",
  "refresh-error",
  "live",
  "drill-off",
  "drill-idle",
  "drill-dialog-real",
  "drill-dialog-stub",
  "drill-dialog-unknown-call",
  "drill-dialog-demo-user",
  "drill-dialog-loading",
  "drill-dialog-error",
  "drill-start-busy",
  "drill-start-alarm-active",
  "drill-daily-limit",
  "drill-warming",
  "drill-injecting",
  "drill-recovering",
  "drill-end-error",
  "drill-status-stale",
  "drill-ending",
  "live-drill",
  "starting",
  "fault-waiting",
  "fault-unacked",
  "fault-acked",
  "ended-failed-denied",
  "ended-ok",
  "ended-old",
  "done-ended-settling",
  "done-max-duration-settling",
  "drill-dialog-settling",
  "incident-long-context",
] as const;

export type ScenarioName = (typeof SCENARIOS)[number];

export const DEFAULT_SCENARIO: ScenarioName = "quiet";

/** An unknown or missing name gives `quiet` (12.2). */
export function resolveScenarioName(raw: string | null | undefined): ScenarioName {
  return (SCENARIOS as readonly string[]).includes(raw ?? "") ? (raw as ScenarioName) : DEFAULT_SCENARIO;
}

export interface ScenarioOptions {
  /** Epoch ms the Scenario starts at. Defaults to the clock. */
  readonly now?: number;
  /** Unit of the fixed delays of `live` and `refresh-error`, in ms. */
  readonly stepMs?: number;
}

export interface Scenario {
  readonly name: ScenarioName;
  readonly source: FixtureDataSource;
  /** Groups of the stub session; `demo` shows the Shared demo dialog. */
  readonly groups: readonly string[];
  /** Drill discovery, source and open-on-load surface; absent for every Scenario but the drill ones (11.1). */
  readonly drill: FixtureDrill;
  /** Starts the timed script, if the Scenario has one. Returns the function that stops it. */
  start(): () => void;
}

/** What the fixture entry hands to the app as `AppDeps.drill`. Every non-drill Scenario is Drill_Off. */
export interface FixtureDrill {
  readonly loadConfig: () => Promise<DrillConfigState>;
  readonly createSource: () => DrillSource;
  readonly initialOpen?: DrillInitialOpen;
}

type LightLevel = 0 | 1 | 2 | 3;
type ContextBody = Omit<ContextReply, "incidentId">;

const must = <T>(result: DataResult<T>): T => {
  if (!result.ok) throw new Error("golden reply does not decode");
  return result.value;
};

const goldenList = must(decodeList(listGolden));
const goldenIncident = must(decodeIncident(incidentGolden));
const goldenReview = must(decodeReview(reviewGolden));
const goldenClosed = must(decodeList({ incidents: reviewGolden.incidents, serverTime: 0 })).incidents;
const emptyReview = must(decodeReview(reviewEmptyGolden));

const shiftIso = (iso: string, deltaMs: number): string => {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : new Date(ms + deltaMs).toISOString();
};

const template = <T extends TimelineEvent["type"]>(type: T) => {
  const found = goldenIncident.timeline.find((e) => e.type === type);
  if (found === undefined) throw new Error(`golden incident has no ${type} event`);
  return found as Extract<TimelineEvent, { type: T }>;
};

interface Plan {
  readonly incidents: IncidentSummary[];
  readonly timelines: Record<string, readonly TimelineEvent[]>;
  readonly review: Review;
  readonly context: ContextBody;
  readonly connection?: "disconnected";
  readonly groups?: readonly string[];
}

/** Open incident from the list golden, opened `ageMs` before `now`. */
function openFrom(index: number, now: number, ageMs: number, lightLevel?: LightLevel): IncidentSummary {
  const base = goldenList.incidents[index];
  if (base === undefined) throw new Error("list golden is short");
  const { lightLevel: _drop, ...rest } = base;
  return { ...rest, occurredAt: new Date(now - ageMs).toISOString(), ...(lightLevel !== undefined && { lightLevel }) };
}

/** Builds one incident timeline from the golden events, each placed `agoMs` before `now`. */
class Timeline {
  private seq = 0;
  readonly events: TimelineEvent[] = [];
  constructor(
    private readonly id: string,
    private readonly now: number,
  ) {}
  add<T extends TimelineEvent["type"]>(type: T, agoMs: number, patch: Partial<Extract<TimelineEvent, { type: T }>> = {}): this {
    const at = new Date(this.now - agoMs).toISOString();
    const base = template(type);
    const extra = "sourceOccurredAt" in base ? { sourceOccurredAt: at } : {};
    this.events.push({ ...base, ...extra, ...patch, incidentId: this.id, seq: ++this.seq, at } as TimelineEvent);
    return this;
  }
  light(level: LightLevel, agoMs: number): this {
    this.events.push({
      incidentId: this.id,
      seq: ++this.seq,
      type: "light_set",
      at: new Date(this.now - agoMs).toISOString(),
      lightLevel: level,
    });
    return this;
  }
}

const TIER1 = { tier: 1 as const, name: "Ada", role: "primary" };
const TIER2 = { tier: 2 as const, name: "Grace", role: "secondary" };

/** Moves a decoded context reply so its window ends 10 s before `now`. */
function retimeContext(ctx: ContextReply, now: number): ContextBody {
  const { incidentId: _id, ...rest } = ctx;
  const end = Date.parse(ctx.window?.to ?? ctx.fetchedAt);
  const delta = now - 10_000 - end;
  return {
    ...rest,
    fetchedAt: shiftIso(ctx.fetchedAt, delta),
    ...(ctx.window !== undefined && { window: { from: shiftIso(ctx.window.from, delta), to: shiftIso(ctx.window.to, delta) } }),
    ...(ctx.logs !== undefined && {
      logs: { ...ctx.logs, lines: ctx.logs.lines.map((l) => ({ ...l, at: shiftIso(l.at, delta) })) },
    }),
    ...(ctx.cloudtrail !== undefined && {
      cloudtrail: { ...ctx.cloudtrail, events: ctx.cloudtrail.events.map((e) => ({ ...e, at: shiftIso(e.at, delta) })) },
    }),
  };
}

const HOUR_MS = 3_600_000;

function reviewAt(review: Review, now: number): Review {
  return { ...review, items: review.items.map((item, i) => ({ ...item, occurredAt: new Date(now - (i + 1) * 2 * HOUR_MS).toISOString() })) };
}

/** Eight rows: the golden items plus fixed variations of them. */
function reviewMany(base: Review): Review {
  const items: ReviewItem[] = [...base.items];
  for (let i = 0; i < 6; i += 1) {
    const from = base.items[i % base.items.length];
    if (from === undefined) break;
    items.push({
      ...from,
      incidentId: `inc-closed-${i + 3}`,
      occurredAt: new Date(Date.parse(from.occurredAt) - (i + 1) * 3 * HOUR_MS).toISOString(),
      ...(from.mttaSeconds !== undefined && { mttaSeconds: from.mttaSeconds + 15 * (i + 1) }),
      mttrSeconds: (from.mttrSeconds ?? 300) + 60 * (i + 1),
    });
  }
  const mean = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  return {
    items,
    averageMttaSeconds: mean(items.flatMap((i) => (i.mttaSeconds === undefined ? [] : [i.mttaSeconds]))),
    averageMttrSeconds: mean(items.flatMap((i) => (i.mttrSeconds === undefined ? [] : [i.mttrSeconds]))),
  };
}

function closedSummaries(review: Review): IncidentSummary[] {
  const source = goldenClosed[0]?.source;
  return review.items.map((i) => ({
    incidentId: i.incidentId,
    status: "closed" as const,
    ...(i.level !== undefined && { level: i.level }),
    lightLevel: 0 as const,
    summary: i.summary,
    occurredAt: i.occurredAt,
    ...(source !== undefined && { source }),
  }));
}

function closedTimelines(review: Review, now: number): Record<string, readonly TimelineEvent[]> {
  const out: Record<string, readonly TimelineEvent[]> = {};
  for (const item of review.items) {
    const sinceOpen = now - Date.parse(item.occurredAt);
    out[item.incidentId] = new Timeline(item.incidentId, now)
      .add("opened", sinceOpen)
      .add("acked", sinceOpen - (item.mttaSeconds ?? 0) * 1000, TIER1)
      .add("closed", sinceOpen - (item.mttrSeconds ?? 0) * 1000).events;
  }
  return out;
}

/** A long free-text reason, shown as received, to check wrapping and the height cap (11.14). */
const LONG_REASON =
  "Threshold Crossed: 2 out of the last 2 datapoints [14.2 (27/11/26 10:04:00), 12.9 (27/11/26 10:03:00)] were greater than the threshold (5.0) (minimum 1 datapoint for OK -> ALARM transition). The alarm was evaluated over two windows, and both breached at the same time, so the composite alarm moved to ALARM. " +
  "The checkout function returned errors for most requests, the 99th percentile latency stayed above the limit for the whole period, and the database connection pool was close to its maximum for several minutes before the first error was logged. ".repeat(2);

/** The ok context with 57 error log lines and 25 CloudTrail rows, on fixed steps (11.14). */
function longContext(ctx: ContextBody, now: number): ContextBody {
  const group = ctx.logs?.lines[0]?.group ?? "/aws/lambda/fixture-checkout";
  const lines = Array.from({ length: 57 }, (_, i) => ({
    at: new Date(now - 15_000 - i * 5_000).toISOString(),
    message: `ERROR checkout failed: upstream timeout after 3000 ms (request ${i + 1})`,
    group,
  }));
  const names = ["UpdateFunctionConfiguration", "PutParameter", "UpdateAlarm", "ModifyDBInstance", "PutRolePolicy"];
  const events = Array.from({ length: 25 }, (_, i) => ({
    at: new Date(now - 20_000 - i * 12_000).toISOString(),
    eventName: names[i % names.length] ?? "UpdateFunctionConfiguration",
    eventSource: "lambda.amazonaws.com",
    resources: [`fixture-resource-${i + 1}`],
    actor: i % 2 === 0 ? "Ada" : "deploy-role",
  }));
  return {
    ...ctx,
    logs: { status: "ok", lines },
    cloudtrail: { status: "ok", events },
  };
}

function plan(name: ScenarioName, now: number): Plan {
  const review = reviewAt(goldenReview, now);
  const closed = closedSummaries(review);
  const closedLines = closedTimelines(review, now);
  const ctxOk = retimeContext(must(decodeContext(contextOkGolden)), now);
  const withOpen = (open: IncidentSummary, events: readonly TimelineEvent[]) => ({
    incidents: [open, ...closed],
    timelines: { [open.incidentId]: events, ...closedLines },
  });
  const quiet: Plan = { review: emptyReview, context: ctxOk, incidents: [], timelines: {} };

  const waiting = () => {
    const a = openFrom(0, now, 40_000, 2);
    const t = new Timeline(a.incidentId, now).add("opened", 40_000).light(2, 39_000).add("call_requested", 38_000, TIER1);
    return { a, t };
  };
  const lost = (callAgoMs: number) => {
    const b = openFrom(1, now, 300_000, 3);
    const t = new Timeline(b.incidentId, now)
      .add("opened", 300_000)
      .light(2, 299_000)
      .add("call_requested", 298_000, TIER1)
      .add("escalated", 178_000, { tier: 2 })
      .light(3, 177_000)
      .add("call_requested", callAgoMs, TIER2);
    return { b, t };
  };

  switch (name) {
    case "level2-waiting":
    case "refresh-error": {
      const { a, t } = waiting();
      return { review, context: ctxOk, ...withOpen(a, t.events) };
    }
    case "offline": {
      const { a, t } = waiting();
      return { review, context: ctxOk, ...withOpen(a, t.events), connection: "disconnected" };
    }
    case "context-partial": {
      const { a, t } = waiting();
      const throttled = retimeContext(must(decodeContext(contextThrottledGolden)), now);
      const context: ContextBody = {
        ...ctxOk,
        logs: { status: "partial", lines: ctxOk.logs?.lines ?? [] },
        ...(throttled.cloudtrail !== undefined && { cloudtrail: throttled.cloudtrail }),
      };
      return { review, context, ...withOpen(a, t.events) };
    }
    case "context-no-logs": {
      const { a, t } = waiting();
      return { review, context: retimeContext(must(decodeContext(contextNoLogsGolden)), now), ...withOpen(a, t.events) };
    }
    case "context-other-account": {
      const { a, t } = waiting();
      return { review, context: retimeContext(must(decodeContext(contextOtherGolden)), now), ...withOpen(a, t.events) };
    }
    case "level2-acked": {
      const { a, t } = waiting();
      return { review, context: ctxOk, ...withOpen(a, t.add("acked", 10_000, TIER1).events) };
    }
    case "level3":
    case "tier2-zero": {
      const { b, t } = lost(name === "level3" ? 20_000 : 600_000);
      return { review, context: ctxOk, ...withOpen(b, t.events) };
    }
    case "fault-unacked":
    case "fault-acked":
    case "ended-failed-denied": {
      const found = fixtureStateIncidents(now)[name];
      if (found === undefined) throw new Error(`no fixture incident for ${name}`);
      return {
        review,
        context: ctxOk,
        incidents: [found.summary, ...closed],
        timelines: { [found.summary.incidentId]: found.timeline, ...closedLines },
      };
    }
    case "incident-long-context": {
      const { a, t } = waiting();
      const open: IncidentSummary = {
        ...a,
        details: { ...a.details, reason: LONG_REASON },
      };
      return { review, context: longContext(ctxOk, now), ...withOpen(open, t.events) };
    }
    case "review-many": {
      const many = reviewMany(review);
      return { ...quiet, review: many, incidents: closedSummaries(many), timelines: closedTimelines(many, now) };
    }
    case "demo-user":
    case "drill-dialog-demo-user":
    case "drill-dialog-loading":
    case "drill-dialog-error":
      return { ...quiet, groups: ["demo"] };
    default:
      return quiet;
  }
}

const DRILL_OFF: DrillConfigState = { status: "off" };
const drillOn = (callMode: unknown = "real", withPhone = false): DrillConfigState => ({
  status: "on",
  drillApiUrl: "https://drill.fixture.invalid",
  callMode,
  // Phone_Available in fixture mode (virtual-phone 2.1, 2.2): shows the sidebar button and the start-dialog path.
  ...(withPhone ? { operatorAudioUrl: "https://audio.fixture.invalid" } : {}),
});

/** The drill part of a Scenario: discovery result, scripted source, surface opened on load (design "Fixture mode"). */
function drillPlan(name: ScenarioName, now: number, live: { run: DrillRun | undefined }): {
  config: DrillConfigState;
  source: DrillSource;
  initialOpen?: DrillInitialOpen;
} {
  const runs = fixtureDrillRunsAt(now);
  const on = (callMode?: unknown) => drillOn(callMode);
  const dialog = (extra: Partial<DrillInitialOpen> = {}): DrillInitialOpen => ({ surface: "dialog", ...extra });
  const popover = (extra: Partial<DrillInitialOpen> = {}): DrillInitialOpen => ({ surface: "popover", ...extra });
  const refusal = (kind: "busy" | "alarm_active" | "daily_limit") => ({
    config: on(),
    source: createFixtureDrillSource({ start: { ok: false, error: { kind } } }),
    initialOpen: dialog({ autoStart: true }),
  });
  const running = (run: DrillRun, extra: Parameters<typeof createFixtureDrillSource>[0] = {}) => ({
    config: on(),
    source: createFixtureDrillSource({ runs: [run], ...extra }),
  });
  switch (name) {
    case "drill-idle":
      return { config: drillOn("real", true), source: createFixtureDrillSource() };
    case "drill-dialog-real":
      return { config: drillOn("real", true), source: createFixtureDrillSource({ runs: [runs.doneSafety] }), initialOpen: dialog() };
    case "drill-dialog-stub":
      return { config: on("stub"), source: createFixtureDrillSource(), initialOpen: dialog() };
    case "drill-dialog-unknown-call":
      return { config: on("carrier-pigeon"), source: createFixtureDrillSource(), initialOpen: dialog() };
    case "drill-dialog-demo-user":
      return { config: on(), source: createFixtureDrillSource({ runs: [runs.doneSafety] }), initialOpen: dialog() };
    case "drill-dialog-settling":
      return {
        config: on(),
        source: createFixtureDrillSource({ runs: [fixtureStateRuns(now)["done-ended-settling"]] }),
        initialOpen: dialog(),
      };
    case "drill-dialog-loading":
      return { config: on(), source: createFixtureDrillSource({ scenarios: "loading" }), initialOpen: dialog() };
    case "drill-dialog-error":
      return { config: on(), source: createFixtureDrillSource({ scenarios: "error" }), initialOpen: dialog() };
    case "drill-start-busy":
      return refusal("busy");
    case "drill-start-alarm-active":
      return refusal("alarm_active");
    case "drill-daily-limit":
      return refusal("daily_limit");
    case "drill-warming":
      return { ...running(runs.warming), initialOpen: popover() };
    case "drill-injecting":
      return { ...running(runs.injecting), initialOpen: popover() };
    case "drill-recovering":
      return { ...running(runs.recovering), initialOpen: popover() };
    case "drill-ending":
      return { ...running(runs.ending), initialOpen: popover() };
    case "drill-end-error":
      return {
        ...running(runs.injecting, { end: { ok: false, error: { kind: "server" } } }),
        initialOpen: popover({ autoEnd: true }),
      };
    case "drill-status-stale": {
      // The first read is good; the one the popover asks for next fails, so the stale line shows.
      let reads = 0;
      return {
        ...running(runs.injecting, { runsError: () => ++reads > 1 }),
        initialOpen: popover({ refreshOnce: true }),
      };
    }
    case "starting":
    case "fault-waiting":
    case "fault-unacked":
    case "fault-acked":
    case "ended-failed-denied":
    case "ended-ok":
    case "ended-old":
    case "done-ended-settling":
    case "done-max-duration-settling": {
      const stateRuns = fixtureStateRuns(now);
      const run = stateRuns[name satisfies DrillStateName];
      // Open on load (11.7, 11.9, 11.10): the other state Scenarios open nothing.
      const surface = {
        "fault-waiting": "notice",
        "fault-acked": "popover",
        "ended-failed-denied": "result",
        "done-ended-settling": "result",
        "done-max-duration-settling": "result",
      } as const;
      const open = surface[name as keyof typeof surface];
      return { ...running(run), ...(open !== undefined && { initialOpen: { surface: open } }) };
    }
    case "live-drill":
      live.run = runs.warming;
      return {
        config: on(),
        source: createFixtureDrillSource({ runs: () => (live.run === undefined ? [] : [live.run]) }),
      };
    default:
      return { config: DRILL_OFF, source: createFixtureDrillSource() };
  }
}

export function createScenario(rawName: string | null | undefined, options: ScenarioOptions = {}): Scenario {
  const name = resolveScenarioName(rawName);
  const now = options.now ?? Date.now();
  const stepMs = options.stepMs ?? 1000;
  const p = plan(name, now);
  const clockStart = Date.now();
  const raw = createFixtureDataSource({
    // `live` edits both while its script runs.
    incidents: p.incidents,
    timelines: p.timelines,
    review: p.review,
    context: p.context,
    ...(p.connection !== undefined && { connection: p.connection }),
    // Server time moves with the browser clock, so countdowns run.
    serverTime: () => now + (Date.now() - clockStart),
  });

  let failOpenReads = name === "load-error";
  const source: FixtureDataSource = {
    ...raw,
    async listIncidents(query) {
      if (failOpenReads && query.status === "open") return { ok: false, error: { kind: "server" } };
      return raw.listIncidents(query);
    },
  };

  const liveRun: { run: DrillRun | undefined } = { run: undefined };
  const dp = drillPlan(name, now, liveRun);
  const drill: FixtureDrill = {
    loadConfig: async () => dp.config,
    createSource: () => dp.source,
    ...(dp.initialOpen !== undefined && { initialOpen: dp.initialOpen }),
  };

  const start = (): (() => void) => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const at = (steps: number, run: () => void) => void timers.push(setTimeout(run, steps * stepMs));
    if (name === "refresh-error") {
      // A reconnect refetches the open list; from then on every open-list read fails (3.7).
      at(1, () => {
        failOpenReads = true;
        source.setConnection("disconnected");
      });
      at(2, () => source.setConnection("connected"));
    }
    if (name === "live" || name === "live-drill") runLive(source, p, at);
    if (name === "live-drill") runLiveDrill(liveRun, now, at);
    return () => timers.forEach(clearTimeout);
  };

  return { name, source, groups: p.groups ?? [], drill, start };
}

/** open, light 2, call tier 1, escalate, call tier 2, ack, close: one step each (12.4). */
function runLive(source: FixtureDataSource, p: Plan, at: (steps: number, run: () => void) => void): void {
  const id = "inc-live-1";
  const { lightLevel: _light, level: _level, ...summary } = openFrom(0, Date.now(), 0);
  const timelines = p.timelines as Record<string, readonly TimelineEvent[]>;
  let seq = 0;
  const push = (event: Record<string, unknown>, change?: Partial<IncidentSummary>) => {
    const full = { ...event, incidentId: id, seq: ++seq, at: new Date().toISOString() } as unknown as TimelineEvent;
    timelines[id] = [...(timelines[id] ?? []), full];
    const index = p.incidents.findIndex((i) => i.incidentId === id);
    const current = p.incidents[index];
    if (current !== undefined && change !== undefined) p.incidents[index] = { ...current, ...change };
    source.emit(full);
  };
  const call = template("call_requested");
  at(1, () => {
    p.incidents.push({ ...summary, incidentId: id, status: "open", occurredAt: new Date().toISOString() });
    push({ type: "opened", sourceOccurredAt: new Date().toISOString() });
  });
  at(2, () => push({ type: "light_set", lightLevel: 2 }, { lightLevel: 2 }));
  at(3, () => push({ type: "call_requested", tier: 1, name: call.name, role: call.role }));
  at(4, () => {
    push({ type: "escalated", tier: 2 });
    push({ type: "light_set", lightLevel: 3 }, { lightLevel: 3 });
  });
  at(5, () => push({ type: "call_requested", ...TIER2 }));
  at(6, () => push({ type: "acked", ...TIER2, channel: "phone" }));
  at(7, () => push({ type: "closed", sourceOccurredAt: new Date().toISOString() }, { status: "closed", lightLevel: 0 }));
}

/**
 * Moves the Run with the `live` script, on the same fixed steps: warming at 1, injecting at 1 (the
 * fault is on when the incident opens), recovering at 7 just before `closed`, done at 9. The
 * `opened` and `closed` events reach the drill state through the same event stream (11.3).
 */
function runLiveDrill(live: { run: DrillRun | undefined }, now: number, at: (steps: number, run: () => void) => void): void {
  const runs = fixtureDrillRunsAt(now);
  at(0.5, () => void (live.run = runs.injecting));
  at(6.5, () => void (live.run = runs.recovering));
  at(9, () => void (live.run = runs.doneEnded));
}
