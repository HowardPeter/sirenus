import type { IncidentEventV0 } from "../../contracts/incident-event/v0/types";
import { logError, logInfo, logWarn } from "../shared/log";
import { toSafeErrors, type ValidationResult } from "../shared/validator";
import { occurredAtSource, toIncidentEvent } from "./mapper";
import { asRecord, readString } from "./readers";
import type { Sender } from "./sender";

export interface AdapterDeps {
  readonly sender: Sender;
  readonly validate: (value: unknown) => ValidationResult;
}

const MAX_LOGGED_ERRORS = 10;
const LOG_ID_MAX = 256;

/** Best-effort event id for log lines when the mapper itself failed. Never throws. */
function safeEventId(event: unknown): string | null {
  try {
    const id = readString(asRecord(event)?.["id"]);
    return id === undefined || id.length === 0 ? null : id.slice(0, LOG_ID_MAX);
  } catch {
    return null;
  }
}

export function createHandler(deps: AdapterDeps): (event: unknown) => Promise<void> {
  return async function handler(event: unknown): Promise<void> {
    let mapped: ReturnType<typeof toIncidentEvent>;
    try {
      mapped = toIncidentEvent(event);
    } catch {
      // The mapper is deterministic: a retry would throw again, so do not rethrow.
      logError("incident_event_unhandled", { step: "map", eventId: safeEventId(event) });
      return;
    }

    if ("skip" in mapped) {
      switch (mapped.skip) {
        case "ignored_state":
          logInfo("alarm_state_ignored", {
            eventId: mapped.eventId,
            alarmName: mapped.alarmName,
            state: mapped.state,
            previousState: mapped.previousState,
          });
          return;
        case "malformed":
          logError("incident_event_malformed", { eventId: mapped.eventId, reason: mapped.reason });
          return;
        case "timestamp_unparseable":
          logError("incident_event_timestamp_unparseable", { eventId: mapped.eventId });
          return;
        case "summary_empty":
          logError("incident_event_summary_empty", { eventId: mapped.eventId });
          return;
      }
      return;
    }

    const incident: IncidentEventV0 = mapped;

    // Before validation, so the warning exists even when validation then fails.
    if (occurredAtSource(event) === "event_time") {
      logWarn("incident_event_timestamp_fallback", { eventId: incident.eventId });
    }

    const result = deps.validate(incident);
    if (!result.ok) {
      logError("incident_event_schema_invalid", {
        eventId: incident.eventId,
        errors: toSafeErrors(result.errors, MAX_LOGGED_ERRORS),
      });
      return;
    }

    const outcome = await deps.sender.send(incident);
    switch (outcome.kind) {
      case "sent":
        logInfo("incident_event_sent", {
          eventId: incident.eventId,
          action: incident.action,
          dedupKey: incident.dedupKey,
          status: outcome.status,
        });
        return;
      case "rejected":
        logError("incident_event_rejected", {
          eventId: incident.eventId,
          status: outcome.status,
          body: outcome.body.slice(0, 500),
        });
        return;
      case "failed":
        logError("incident_event_failed", {
          eventId: incident.eventId,
          attempt: outcome.attempts,
          reason: outcome.reason,
        });
        throw new Error("incident_event_delivery_failed");
    }
  };
}
