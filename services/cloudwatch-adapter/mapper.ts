import type {
  Details,
  IncidentEventV0,
  OpenIncidentEvent,
  ResolveIncidentEvent,
} from "../../contracts/incident-event/v0/types";
import { cleanSummaryText, truncateReason } from "./clean";
import { asRecord, readNonBlank, readString } from "./readers";
import { normalizeTimestamp } from "./timestamp";

export type SkipReason =
  | {
      skip: "ignored_state";
      state: string | null;
      previousState: string | null;
      alarmName: string | null;
      eventId: string;
    }
  | {
      skip: "malformed";
      reason:
        | "wrong_source"
        | "wrong_detail_type"
        | "missing_event_id"
        | "missing_alarm_arn"
        | "missing_detail";
      eventId: string | null;
    }
  | { skip: "timestamp_unparseable"; eventId: string }
  | { skip: "summary_empty"; eventId: string };

const LOG_FIELD_MAX = 256;

function logString(value: unknown): string | null {
  const s = readString(value);
  return s === undefined ? null : s.slice(0, LOG_FIELD_MAX);
}

/** Shared by the mapper and occurredAtSource so they cannot drift. */
function resolveOccurredAt(
  cwEvent: unknown,
): { value: string; source: "state_timestamp" | "event_time" } | undefined {
  const root = asRecord(cwEvent);
  const state = asRecord(asRecord(root?.["detail"])?.["state"]);
  const fromState = normalizeTimestamp(state?.["timestamp"]);
  if (fromState !== undefined) {
    return { value: fromState, source: "state_timestamp" };
  }
  const fromTime = normalizeTimestamp(root?.["time"]);
  if (fromTime !== undefined) {
    return { value: fromTime, source: "event_time" };
  }
  return undefined;
}

/** Which input `occurredAt` came from. Pure. undefined when neither parses. */
export function occurredAtSource(cwEvent: unknown): "state_timestamp" | "event_time" | undefined {
  return resolveOccurredAt(cwEvent)?.source;
}

/** Pure. No I/O, no clock, no randomness. */
export function toIncidentEvent(cwEvent: unknown): IncidentEventV0 | SkipReason {
  const root = asRecord(cwEvent);
  const rawId = readString(root?.["id"]);
  const logId = rawId !== undefined && rawId.length > 0 ? rawId : null;

  if (root?.["source"] !== "aws.cloudwatch") {
    return { skip: "malformed", reason: "wrong_source", eventId: logId };
  }
  if (root["detail-type"] !== "CloudWatch Alarm State Change") {
    return { skip: "malformed", reason: "wrong_detail_type", eventId: logId };
  }
  if (rawId === undefined || rawId.length === 0) {
    return { skip: "malformed", reason: "missing_event_id", eventId: null };
  }
  const eventId = rawId;

  const resources = root["resources"];
  const arn = Array.isArray(resources) ? readNonBlank(resources[0]) : undefined;
  if (arn === undefined) {
    return { skip: "malformed", reason: "missing_alarm_arn", eventId };
  }

  const detail = asRecord(root["detail"]);
  if (detail === undefined) {
    return { skip: "malformed", reason: "missing_detail", eventId };
  }

  const state = asRecord(detail["state"]);
  const stateValue = state?.["value"];
  if (stateValue !== "ALARM" && stateValue !== "OK") {
    return {
      skip: "ignored_state",
      state: logString(stateValue),
      previousState: logString(asRecord(detail["previousState"])?.["value"]),
      alarmName: logString(detail["alarmName"]),
      eventId,
    };
  }

  const occurred = resolveOccurredAt(cwEvent);
  if (occurred === undefined) {
    return { skip: "timestamp_unparseable", eventId };
  }

  const description = cleanSummaryText(asRecord(detail["configuration"])?.["description"]);
  const summary = description !== "" ? description : cleanSummaryText(detail["alarmName"]);
  if (summary === "") {
    return { skip: "summary_empty", eventId };
  }

  const details: Details = {};
  const alarmName = readString(detail["alarmName"]);
  if (alarmName !== undefined && alarmName !== "") {
    details["alarmName"] = alarmName;
  }
  const region = readString(root["region"]);
  if (region !== undefined && region !== "") {
    details["region"] = region;
  }
  const reason = readString(state?.["reason"]);
  if (reason !== undefined && reason !== "") {
    details["reason"] = truncateReason(reason);
  }

  const source = { kind: "cloudwatch-alarm", ref: arn };

  if (stateValue === "ALARM") {
    const open: OpenIncidentEvent = {
      schemaVersion: "0",
      eventId,
      action: "open",
      level: 2,
      dedupKey: arn,
      source,
      summary,
      occurredAt: occurred.value,
      details,
    };
    return open;
  }
  const resolve: ResolveIncidentEvent = {
    schemaVersion: "0",
    eventId,
    action: "resolve",
    dedupKey: arn,
    source,
    summary,
    occurredAt: occurred.value,
    details,
  };
  return resolve;
}
