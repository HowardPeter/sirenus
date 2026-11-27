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
import { decodeContext, decodeIncident, decodeList, decodeReview } from "../live/wire";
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
  /** Starts the timed script, if the Scenario has one. Returns the function that stops it. */
  start(): () => void;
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
    case "review-many": {
      const many = reviewMany(review);
      return { ...quiet, review: many, incidents: closedSummaries(many), timelines: closedTimelines(many, now) };
    }
    case "demo-user":
      return { ...quiet, groups: ["demo"] };
    default:
      return quiet;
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
    if (name === "live") runLive(source, p, at);
    return () => timers.forEach(clearTimeout);
  };

  return { name, source, groups: p.groups ?? [], start };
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
