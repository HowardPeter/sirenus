/**
 * Scope of the Context_API (design "Context"): which sections an incident gets,
 * from its `source`, the own account and region, and the Window. Pure; no AWS calls.
 */

/** Alarm tag whose value is a log group name prefix (Alarm_Tag, 6.1). */
export const ALARM_LOGS_TAG = "sirenus:logs";

import type { IncidentSource } from "../../contracts/incident-event/v0/types";

const MINUTE_MS = 60_000;

export interface OwnScope {
  readonly account: string;
  readonly region: string;
}

export interface ArnParts {
  readonly partition: string;
  readonly service: string;
  readonly region: string;
  readonly account: string;
  readonly resource: string;
}

export interface AlarmArn extends ArnParts {
  readonly alarmName: string;
}

/** Splits any ARN into its parts; null when `value` is not an ARN. */
export function parseArn(value: unknown): ArnParts | null {
  if (typeof value !== "string") return null;
  const m = /^arn:(aws[a-z-]*):([a-z0-9-]+):([a-z0-9-]*):(\d{12})?:(.+)$/.exec(value);
  if (!m) return null;
  return { partition: m[1]!, service: m[2]!, region: m[3]!, account: m[4] ?? "", resource: m[5]! };
}

/** Parses a CloudWatch alarm ARN (metric or composite); null for anything else (6.5). */
export function parseAlarmArn(value: unknown): AlarmArn | null {
  const arn = parseArn(value);
  if (!arn || arn.service !== "cloudwatch" || arn.region === "" || arn.account === "") return null;
  if (!arn.resource.startsWith("alarm:") || arn.resource.length === "alarm:".length) return null;
  return { ...arn, alarmName: arn.resource.slice("alarm:".length) };
}

/** The own account and region, taken from the function's own ARN (design "Context"). */
export function parseOwnScope(functionArn: string): OwnScope {
  const arn = parseArn(functionArn);
  if (!arn || arn.region === "" || arn.account === "") {
    throw new Error("own scope: not a regional ARN with an account");
  }
  return { account: arn.account, region: arn.region };
}

/**
 * True when `ref` is an ARN that names another account or another region (6.6).
 * A ref that is not an ARN, or a global ARN without region, is not "other".
 */
export function isOtherScope(ref: string, own: OwnScope): boolean {
  const arn = parseArn(ref);
  if (!arn) return false;
  if (arn.account !== "" && arn.account !== own.account) return true;
  return arn.region !== "" && arn.region !== own.region;
}

/** Reader registry keyed by `source.kind` (6.5, 7.5). Only kinds with a reader are present. */
export interface ReaderRegistry<R> {
  get(kind: string): R | undefined;
}

export function createReaderRegistry<R>(entries: Readonly<Record<string, R>>): ReaderRegistry<R> {
  const map = new Map<string, R>(Object.entries(entries));
  return { get: (kind) => map.get(kind) };
}

/** What the Context_API builds for one incident. */
export type ScopeDecision =
  | { readonly sections: "none"; readonly skipped: "other_account" }
  | { readonly sections: "cloudtrail" }
  | { readonly sections: "logs"; readonly alarm: AlarmArn };

/**
 * Decides the sections from `source` alone (6.1, 6.5, 6.6, 7.5). "logs" still needs a matching
 * tag and log group, which the reader finds; their absence gives no logs section and no error.
 */
export function resolveScope<R>(
  source: IncidentSource | undefined,
  own: OwnScope,
  readers: ReaderRegistry<R>,
): ScopeDecision {
  if (!source || typeof source.ref !== "string" || typeof source.kind !== "string") {
    return { sections: "cloudtrail" };
  }
  if (isOtherScope(source.ref, own)) return { sections: "none", skipped: "other_account" };
  if (!readers.get(source.kind)) return { sections: "cloudtrail" };
  const alarm = parseAlarmArn(source.ref);
  return alarm ? { sections: "logs", alarm } : { sections: "cloudtrail" };
}

/** The log group prefix from an alarm's tags; null when the tag is absent or empty (6.5). */
export function logGroupPrefixFromTags(
  tags: ReadonlyArray<{ readonly Key?: string | undefined; readonly Value?: string | undefined }> | undefined,
): string | null {
  const tag = tags?.find((t) => t.Key === ALARM_LOGS_TAG);
  const value = tag?.Value?.trim();
  return value ? value : null;
}

export interface Window {
  readonly startMs: number;
  readonly endMs: number;
}

/**
 * The Window: `minutesBefore` before `occurredAt`, to the close time, or now while open
 * (design "Context"). Times are RFC 3339 strings or epoch ms.
 */
export function computeWindow(
  occurredAt: string | number,
  closedAt: string | number | undefined,
  nowMs: number,
  minutesBefore: number,
): Window {
  const occurredMs = toMs(occurredAt);
  const startMs = occurredMs - minutesBefore * MINUTE_MS;
  const endMs = closedAt === undefined ? nowMs : toMs(closedAt);
  return { startMs, endMs: Math.max(endMs, startMs) };
}

function toMs(value: string | number): number {
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) throw new RangeError("window: not a valid time");
  return ms;
}
