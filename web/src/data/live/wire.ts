/**
 * Wire decoding for the four read routes (bugfix design "Fix Implementation", wire.ts).
 * Each decoder checks the reply shape of `web-read` / `web-context`, then builds the screen-facing
 * value field by field, so wire-only fields (such as `group`) never reach a screen. A wrong shape
 * gives a `server` DataError; nothing here throws. The wire types stay private to this folder.
 */
import type {
  AckChannel,
  CloudTrailStatus,
  ContextReply,
  DataResult,
  IncidentDetail,
  IncidentList,
  IncidentSummary,
  Level,
  LogsStatus,
  Review,
  ReviewItem,
  Tier,
  TimelineEvent,
} from "../data-source";
import { isTimelineEvent } from "./parse-message";

/** Raised inside a decoder when the shape is wrong; caught by `decode`. */
class WireError extends Error {}

function bad(): never {
  throw new WireError("wire shape");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function obj(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : bad();
}

function str(value: unknown): string {
  return typeof value === "string" ? value : bad();
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : bad();
}

function arr(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : bad();
}

function level(value: unknown): Level {
  return value === 0 || value === 1 || value === 2 || value === 3 ? value : bad();
}

function tier(value: unknown): Tier {
  return value === 1 || value === 2 ? value : bad();
}

function channel(value: unknown): AckChannel {
  return value === "web" || value === "phone" ? value : bad();
}

/** Milliseconds to seconds without rounding; `null` is absent (2.2, 2.3). */
function seconds(value: unknown): number | undefined {
  return value === null ? undefined : num(value) / 1000;
}

function decode<T>(body: unknown, map: (body: Record<string, unknown>) => T): DataResult<T> {
  try {
    return { ok: true, value: map(obj(body)) };
  } catch {
    return { ok: false, error: { kind: "server" } };
  }
}

function summary(raw: unknown): IncidentSummary {
  const item = obj(raw);
  const status = item["status"];
  if (status !== "open" && status !== "closed") bad();
  const source = item["source"];
  let mappedSource: { kind: string; ref: string } | undefined;
  if (source !== undefined) {
    const s = obj(source);
    mappedSource = { kind: str(s["kind"]), ref: str(s["ref"]) };
  }
  // `details` is display only: anything but a plain object is dropped, not an error (2.14).
  const details = item["details"];
  return {
    incidentId: str(item["incidentId"]),
    status,
    ...(item["level"] !== undefined && { level: level(item["level"]) }),
    ...(item["lightLevel"] !== undefined && { lightLevel: level(item["lightLevel"]) }),
    summary: str(item["summary"]),
    occurredAt: str(item["occurredAt"]),
    ...(mappedSource !== undefined && { source: mappedSource }),
    ...(isRecord(details) && { details }),
  };
}

export function decodeList(body: unknown): DataResult<IncidentList> {
  return decode(body, (b) => ({
    incidents: arr(b["incidents"]).map(summary),
    serverTime: num(b["serverTime"]),
    ...(b["incomplete"] === true && { incomplete: true as const }),
  }));
}

export function decodeIncident(body: unknown): DataResult<IncidentDetail> {
  return decode(body, (b) => ({
    incident: summary(b["incident"]),
    timeline: arr(b["timeline"]).map((event) =>
      isTimelineEvent(event) ? event : bad(),
    ) as unknown as readonly TimelineEvent[],
    serverTime: num(b["serverTime"]),
  }));
}

function reviewItem(raw: unknown): ReviewItem {
  const item = obj(raw);
  const metrics = obj(item["metrics"]);
  const mtta = seconds(metrics["mttaMs"]);
  const mttr = seconds(metrics["mttrMs"]);
  const ch = metrics["channel"];
  const t = metrics["tier"];
  return {
    incidentId: str(item["incidentId"]),
    summary: str(item["summary"]),
    occurredAt: str(item["occurredAt"]),
    ...(item["level"] !== undefined && { level: level(item["level"]) }),
    ...(mtta !== undefined && { mttaSeconds: mtta }),
    ...(mttr !== undefined && { mttrSeconds: mttr }),
    escalations: num(metrics["escalations"]),
    ...(ch !== null && { channel: channel(ch) }),
    ...(t !== null && { tier: tier(t) }),
  };
}

export function decodeReview(body: unknown): DataResult<Review> {
  return decode(body, (b) => {
    const items = arr(b["incidents"]).map(reviewItem);
    const rawAverages = b["averages"];
    const averages = rawAverages === null ? undefined : obj(rawAverages);
    const mtta = averages === undefined ? undefined : seconds(averages["mttaMs"]);
    const mttr = averages === undefined ? undefined : seconds(averages["mttrMs"]);
    return {
      items,
      ...(mtta !== undefined && { averageMttaSeconds: mtta }),
      ...(mttr !== undefined && { averageMttrSeconds: mttr }),
      ...(b["incomplete"] === true && { incomplete: true as const }),
    };
  });
}

function logsStatus(value: unknown): LogsStatus {
  return value === "ok" || value === "partial" || value === "error" ? value : bad();
}

function trailStatus(value: unknown): CloudTrailStatus {
  return value === "ok" || value === "throttled" || value === "error" ? value : bad();
}

/**
 * Logs Insights `@timestamp` ("2026-11-20 10:02:00.000") is UTC without a zone. Turn it into ISO UTC
 * so logs and CloudTrail agree whatever the browser zone. Anything else is kept as received.
 */
function logsTime(value: string): string {
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)$/.exec(value);
  if (m === null) return value;
  const date = new Date(`${m[1]}T${m[2]}Z`);
  return Number.isNaN(date.getTime()) ? value : date.toISOString();
}

export function decodeContext(body: unknown): DataResult<ContextReply> {
  return decode(body, (b) => {
    const fetchedAt = new Date(num(b["fetchedAt"]));
    if (Number.isNaN(fetchedAt.getTime())) bad();
    let window: { from: string; to: string } | undefined;
    if (b["window"] !== undefined) {
      const w = obj(b["window"]);
      window = { from: str(w["start"]), to: str(w["end"]) };
    }
    if (b["skipped"] !== undefined && b["skipped"] !== "other_account") bad();
    let logs: ContextReply["logs"];
    if (b["logs"] !== undefined) {
      const l = obj(b["logs"]);
      logs = {
        status: logsStatus(l["status"]),
        lines: arr(l["lines"]).map((raw) => {
          const line = obj(raw);
          return { at: logsTime(str(line["time"])), message: str(line["message"]), group: str(line["group"]) };
        }),
      };
    }
    let cloudtrail: ContextReply["cloudtrail"];
    if (b["cloudtrail"] !== undefined) {
      const c = obj(b["cloudtrail"]);
      cloudtrail = {
        status: trailStatus(c["status"]),
        events: arr(c["events"]).map((raw) => {
          const event = obj(raw);
          return {
            // An unknown time is the empty string; the time formatter shows it as empty text (2.4).
            at: str(event["time"]),
            eventName: str(event["eventName"]),
            eventSource: str(event["eventSource"]),
            resources: arr(event["resources"]).map(str),
            actor: str(event["actor"]),
          };
        }),
      };
    }
    return {
      incidentId: str(b["incidentId"]),
      fetchedAt: fetchedAt.toISOString(),
      ...(window !== undefined && { window }),
      ...(b["skipped"] === "other_account" && { skipped: "other_account" as const }),
      ...(logs !== undefined && { logs }),
      ...(cloudtrail !== undefined && { cloudtrail }),
    };
  });
}
