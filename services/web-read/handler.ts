// Read API HTTP shell, see control-room-ui design "Routes", "Read API" and "Metrics store decision".
// Three read routes: list incidents, one incident with its timeline, review metrics. Replies hold a
// whitelist of incident fields only, so the wait token, ack record and roster never leave (3.5, 3.7).
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { logError, logWarn } from "../shared/log.js";
import { averageMetrics, computeMetrics, type IncidentMetrics } from "../shared/metrics.js";
import { isValidIncidentId, projectTimelineEvent } from "../shared/web-projection.js";
import type { IncidentStatus } from "../engine/table.js";
import type { TimelineEvent } from "../engine/timeline.js";
import { listIncidents, type IncidentIndex, type ListResult } from "./list.js";

type Item = Readonly<Record<string, unknown>>;

/** Stored metrics live 30 days (design "Metrics store decision"). Product behaviour, not config. */
export const METRICS_TTL_SECONDS = 30 * 24 * 60 * 60;

export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;

export interface IncidentReader {
  /** The incident item, or undefined when it does not exist. */
  getIncident(incidentId: string): Promise<Item | undefined>;
  /** All `E#` items of the incident in `seq` order, as stored. */
  queryTimeline(incidentId: string): Promise<readonly Item[]>;
}

/** The web table `MET#<incidentId>` items. */
export interface MetricsStore {
  /** Stored metrics of the given incidents; ids without a usable item are left out. */
  getMany(incidentIds: readonly string[]): Promise<ReadonlyMap<string, IncidentMetrics>>;
  /** Idempotent write; two containers writing the same value is fine. */
  put(incidentId: string, metrics: IncidentMetrics, expiresAt: number): Promise<void>;
}

export interface WebReadDeps {
  readonly index: IncidentIndex;
  readonly incidents: IncidentReader;
  readonly metrics: MetricsStore;
  /** Epoch milliseconds; injectable for tests. */
  readonly now?: () => number;
}

const HEADERS = { "content-type": "application/json" } as const;

function respond(statusCode: number, body: Record<string, unknown>): APIGatewayProxyStructuredResultV2 {
  return { statusCode, headers: { ...HEADERS }, body: JSON.stringify(body) };
}

function rejected(reason: string): APIGatewayProxyStructuredResultV2 {
  logWarn("web_request_rejected", { reason });
  return respond(400, { result: "bad_request", reason });
}

function notFound(): APIGatewayProxyStructuredResultV2 {
  return respond(404, { result: "not_found" });
}

/** Whole number 1 to 50 as plain digits; absent gives the default; anything else is undefined (3.3). */
function parseLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return DEFAULT_LIMIT;
  if (!/^[0-9]{1,2}$/.test(raw)) return undefined;
  const value = Number(raw);
  return value >= 1 && value <= MAX_LIMIT ? value : undefined;
}

function isLightLevel(value: unknown): value is 0 | 1 | 2 | 3 {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

/**
 * The field whitelist of a returned incident (3.5, 3.7): id, status, level, summary, occurredAt,
 * source, lightLevel. A field the item lacks is left out, so `lightLevel` is absent without one.
 */
export function toIncidentView(item: Item): Record<string, unknown> {
  const view: Record<string, unknown> = { incidentId: item["pk"] };
  for (const field of ["status", "level", "summary", "occurredAt"] as const) {
    if (item[field] !== undefined) view[field] = item[field];
  }
  const source = item["source"];
  if (typeof source === "object" && source !== null) {
    const { kind, ref } = source as Record<string, unknown>;
    view["source"] = { kind, ref };
  }
  if (isLightLevel(item["lightLevel"])) view["lightLevel"] = item["lightLevel"];
  return view;
}

function metricsView(metrics: IncidentMetrics): Record<string, unknown> {
  return {
    mttaMs: metrics.mttaMs,
    mttrMs: metrics.mttrMs,
    escalations: metrics.escalations,
    channel: metrics.channel,
    tier: metrics.tier,
  };
}

/** Carries the name of the failed step, so the error log names the step only. */
class StepError extends Error {
  constructor(readonly step: string) {
    super(step);
  }
}

async function step<T>(name: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch {
    throw new StepError(name);
  }
}

export function createWebReadHandler(
  deps: WebReadDeps,
): (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyStructuredResultV2> {
  const now = deps.now ?? Date.now;

  async function handleList(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    const query = event.queryStringParameters ?? {};
    const status = query["status"];
    if (status !== "open" && status !== "closed") return rejected("status");
    const limit = parseLimit(query["limit"]);
    if (limit === undefined) return rejected("limit");
    const result = await step("list", () => listIncidents(deps.index, { status, limit }));
    return respond(200, {
      incidents: result.items.map(toIncidentView),
      serverTime: now(),
      ...(result.incomplete === true && { incomplete: true }),
    });
  }

  async function handleIncident(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    const id = event.pathParameters?.["id"];
    if (!isValidIncidentId(id)) return rejected("incident_id");
    const item = await step("get_incident", () => deps.incidents.getIncident(id));
    if (item === undefined) return notFound();
    const timeline = await step("get_timeline", () => deps.incidents.queryTimeline(id));
    // `details` goes out on this route only; list and review use toIncidentView alone (2.10, 2.11, 3.6).
    const details = item["details"];
    return respond(200, {
      incident: { ...toIncidentView(item), ...(details !== undefined && { details }) },
      timeline: timeline.map(projectTimelineEvent),
      serverTime: now(),
    });
  }

  /** Stored metrics where present; computed from the timeline only for the rest (5.8, 5.9). */
  async function metricsFor(items: ListResult["items"]): Promise<Map<string, IncidentMetrics>> {
    const ids = items.map((item) => String(item["pk"]));
    const found = new Map<string, IncidentMetrics>();
    try {
      for (const [id, metrics] of await deps.metrics.getMany(ids)) found.set(id, metrics);
    } catch {
      // A failed read of the store only costs timeline reads; the review still works.
      logWarn("metrics_store_failed", { step: "read" });
    }
    for (const item of items) {
      const id = String(item["pk"]);
      if (found.has(id)) continue;
      const timeline = await step("get_timeline", () => deps.incidents.queryTimeline(id));
      const metrics = computeMetrics(timeline as unknown as readonly TimelineEvent[]);
      found.set(id, metrics);
      // Only a closed incident is stored; its timeline never changes again (5.7).
      if (item["status"] !== "closed") continue;
      try {
        await deps.metrics.put(id, metrics, Math.floor(now() / 1000) + METRICS_TTL_SECONDS);
      } catch {
        logWarn("metrics_store_failed", { incidentId: id, step: "write" });
      }
    }
    return found;
  }

  async function handleReview(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyStructuredResultV2> {
    const limit = parseLimit(event.queryStringParameters?.["limit"]);
    if (limit === undefined) return rejected("limit");
    const status: IncidentStatus = "closed"; // open incidents are excluded from review (5.7)
    const result = await step("list", () => listIncidents(deps.index, { status, limit }));
    const metrics = await metricsFor(result.items);
    const all = result.items.map((item) => metrics.get(String(item["pk"])) as IncidentMetrics);
    return respond(200, {
      incidents: result.items.map((item, i) => ({
        ...toIncidentView(item),
        metrics: metricsView(all[i] as IncidentMetrics),
      })),
      averages: averageMetrics(all),
      ...(result.incomplete === true && { incomplete: true }),
    });
  }

  return async (event) => {
    try {
      switch (event.routeKey) {
        case "GET /v0/incidents":
          return await handleList(event);
        case "GET /v0/incidents/{id}":
          return await handleIncident(event);
        case "GET /v0/review":
          return await handleReview(event);
        default:
          return notFound();
      }
    } catch (err) {
      logError("web_read_failed", { step: err instanceof StepError ? err.step : "unknown" });
      return respond(500, { result: "internal_error" });
    }
  };
}
