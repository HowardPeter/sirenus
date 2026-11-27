// Context API HTTP shell, see control-room-ui design "Context" and "Cache rules".
// Order: validate the id, read the incident, decide from the cache, build the sections in parallel,
// store, reply. CloudTrail events are redacted inside the reader; nothing else is copied into a reply.
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from "aws-lambda";
import type { IncidentSource } from "../../contracts/incident-event/v0/types.js";
import { logError, logInfo, logWarn } from "../shared/log.js";
import { isValidIncidentId } from "../shared/web-projection.js";
import { decideCache, expiresAtSeconds } from "./cache.js";
import type { ClientsResult } from "./clients.js";
import type { CloudTrailSection, ReadCloudTrailInput } from "./cloudtrail-reader.js";
import type { LogsResult, ReadLogsInput } from "./logs-reader.js";
import { computeWindow, createReaderRegistry, parseOwnScope, resolveScope, type OwnScope } from "./scope.js";

type Item = Readonly<Record<string, unknown>>;

/** Default minutes before `occurredAt` when `CONTEXT_WINDOW_MINUTES` is not set. */
export const DEFAULT_WINDOW_MINUTES = 15;

/** Source kinds that have a logs reader (6.5, 7.5). */
const LOG_READER_KINDS = createReaderRegistry({ "cloudwatch-alarm": true });

/** A stored context reply of the web table (`CTX#<incidentId>`). */
export interface StoredContextItem {
  readonly reply: Readonly<Record<string, unknown>>;
  /** Epoch ms when the reply was built. */
  readonly fetchedAt: number;
}

export interface ContextIncidentReader {
  /** The incident item, or undefined when it does not exist. */
  getIncident(incidentId: string): Promise<Item | undefined>;
  /** The last `E#` item of the incident (highest `seq`), or undefined when there is none. */
  getLastEvent(incidentId: string): Promise<Item | undefined>;
}

export interface ContextCacheStore {
  get(incidentId: string): Promise<StoredContextItem | undefined>;
  put(incidentId: string, item: StoredContextItem, expiresAt: number): Promise<void>;
}

export interface WebContextDeps {
  readonly incidents: ContextIncidentReader;
  readonly cache: ContextCacheStore;
  /** The one client factory, `getContextClients` in production. */
  readonly getClients: (ref: string | undefined, own: OwnScope) => ClientsResult;
  readonly readLogs: (input: ReadLogsInput) => Promise<LogsResult>;
  readonly readCloudTrail: (input: ReadCloudTrailInput) => Promise<CloudTrailSection>;
  readonly windowMinutes?: number;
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

function statusOf(section: unknown): string | undefined {
  const status = (section as { status?: unknown } | undefined)?.status;
  return typeof status === "string" ? status : undefined;
}

/** `refresh=1` asks to bypass a stored reply (8.4). */
function wantsRefresh(event: APIGatewayProxyEventV2): boolean {
  return event.queryStringParameters?.["refresh"] === "1";
}

export function createWebContextHandler(
  deps: WebContextDeps,
): (event: APIGatewayProxyEventV2, context: Context) => Promise<APIGatewayProxyStructuredResultV2> {
  const now = deps.now ?? Date.now;
  const windowMinutes = deps.windowMinutes ?? DEFAULT_WINDOW_MINUTES;

  /** A section fails alone: a reader that throws becomes an error status for that section (6.7, 7.4). */
  async function logsSection(input: ReadLogsInput): Promise<LogsResult> {
    try {
      return await deps.readLogs(input);
    } catch {
      return { status: "error", lines: [] };
    }
  }

  async function trailSection(input: ReadCloudTrailInput): Promise<CloudTrailSection> {
    try {
      return await deps.readCloudTrail(input);
    } catch {
      return { status: "error", events: [] };
    }
  }

  async function handle(event: APIGatewayProxyEventV2, context: Context): Promise<APIGatewayProxyStructuredResultV2> {
    const id = event.pathParameters?.["id"];
    if (!isValidIncidentId(id)) return rejected("incident_id"); // before any read (6.9)

    const incident = await step("get_incident", () => deps.incidents.getIncident(id));
    if (incident === undefined) return respond(404, { result: "not_found" }); // before any AWS call (6.8)

    const nowMs = now();
    const last = await step("get_last_event", () => deps.incidents.getLastEvent(id));
    const closedAt = last?.["type"] === "closed" ? last["sourceOccurredAt"] : undefined;
    const closedAtMs = typeof closedAt === "string" ? Date.parse(closedAt) : undefined;
    const closedMs = closedAtMs !== undefined && Number.isFinite(closedAtMs) ? closedAtMs : undefined;
    const refresh = wantsRefresh(event);

    let stored: StoredContextItem | undefined;
    try {
      stored = await deps.cache.get(id);
    } catch {
      logWarn("context_section_failed", { incidentId: id, section: "cache", status: "read_error" });
    }
    const decision = decideCache({
      stored: stored === undefined ? undefined : { fetchedAtMs: stored.fetchedAt },
      closedAtMs: closedMs,
      nowMs,
      refresh,
    });
    if (stored !== undefined && decision.action === "serve") {
      logInfo("context_served", {
        incidentId: id,
        source: "cache",
        logs: statusOf(stored.reply["logs"]),
        cloudtrail: statusOf(stored.reply["cloudtrail"]),
      });
      return respond(200, { ...stored.reply, fetchedAt: stored.fetchedAt }); // 8.5
    }

    const own = parseOwnScope(context.invokedFunctionArn);
    const rawSource = incident["source"];
    const source =
      typeof rawSource === "object" && rawSource !== null
        ? (rawSource as { kind: string; ref: string })
        : undefined;
    const scope = resolveScope(source, own, LOG_READER_KINDS);

    if (scope.sections === "none") {
      logWarn("context_other_account", { incidentId: id });
      return respond(200, { incidentId: id, fetchedAt: nowMs, skipped: scope.skipped });
    }

    const window = computeWindow(
      String(incident["occurredAt"]),
      typeof closedAt === "string" ? closedAt : undefined,
      nowMs,
      windowMinutes,
    );
    const clientsResult = deps.getClients(source?.ref, own);
    if (!clientsResult.ok) {
      logWarn("context_other_account", { incidentId: id });
      return respond(200, { incidentId: id, fetchedAt: nowMs, skipped: clientsResult.reason });
    }
    const { clients } = clientsResult;

    // Sections run in parallel and fail alone.
    const [logs, cloudtrail] = await Promise.all([
      scope.sections === "logs"
        ? logsSection({ clients, alarmArn: source!.ref, window })
        : Promise.resolve<LogsResult>(null),
      trailSection({ clients, window }),
    ]);
    if (logs !== null && logs.status === "error") {
      logWarn("context_section_failed", { incidentId: id, section: "logs", status: logs.status });
    }
    if (cloudtrail.status !== "ok") {
      logWarn("context_section_failed", { incidentId: id, section: "cloudtrail", status: cloudtrail.status });
    }

    const reply: Record<string, unknown> = {
      incidentId: id,
      fetchedAt: nowMs,
      window: { start: new Date(window.startMs).toISOString(), end: new Date(window.endMs).toISOString() },
      ...(logs !== null && { logs }),
      cloudtrail,
    };

    try {
      await deps.cache.put(id, { reply, fetchedAt: nowMs }, expiresAtSeconds(nowMs, closedMs));
    } catch {
      // A failed cache write never fails the reply.
      logWarn("context_section_failed", { incidentId: id, section: "cache", status: "write_error" });
    }

    logInfo("context_served", {
      incidentId: id,
      source: stored !== undefined && refresh ? "refreshed" : "built",
      logs: statusOf(logs ?? undefined),
      cloudtrail: cloudtrail.status,
    });
    return respond(200, reply);
  }

  return async (event, context) => {
    try {
      return await handle(event, context);
    } catch (err) {
      logError("context_failed", { step: err instanceof StepError ? err.step : "unknown" });
      return respond(500, { result: "internal_error" });
    }
  };
}
