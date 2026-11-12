import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import type { IncidentEventV0 } from "../../contracts/incident-event/v0/types";
import { logError, logInfo, logWarn } from "../shared/log";
import { toSafeErrors, validateIncidentEvent } from "../shared/validator";
import { decodeBody, MAX_BODY_BYTES } from "./body";

export interface IngestDeps {
  readonly accept: (event: IncidentEventV0) => Promise<void>;
}

const HEADERS = { "content-type": "application/json" } as const;

function respond(
  statusCode: number,
  body: Record<string, unknown>,
): APIGatewayProxyStructuredResultV2 {
  return { statusCode, headers: { ...HEADERS }, body: JSON.stringify(body) };
}

function internalError(): APIGatewayProxyStructuredResultV2 {
  return respond(500, { accepted: false, errors: [{ message: "internal error" }] });
}

function errorName(err: unknown): string {
  return err instanceof Error && err.name ? err.name : "UnknownError";
}

const DECODE_MESSAGES = {
  not_json: "body is not valid JSON",
  bad_base64: "body is not valid base64",
  too_large: `body is too large (max ${MAX_BODY_BYTES} bytes)`,
} as const;

export function createIngestHandler(
  deps: IngestDeps,
): (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyStructuredResultV2> {
  return async (event) => {
    try {
      const decoded = decodeBody(event.body, event.isBase64Encoded);
      if (!decoded.ok) {
        logWarn("incident_event_invalid", { reason: decoded.reason, errorCount: 1 });
        return respond(400, {
          accepted: false,
          errors: [{ message: DECODE_MESSAGES[decoded.reason] }],
        });
      }

      const result = validateIncidentEvent(decoded.value);
      if (!result.ok) {
        logWarn("incident_event_invalid", {
          reason: "schema",
          errorCount: result.errors.length,
        });
        return respond(400, { accepted: false, errors: toSafeErrors(result.errors, 50) });
      }

      const incident = result.event;
      try {
        await deps.accept(incident);
      } catch (err) {
        logError("incident_event_accept_failed", {
          eventId: incident.eventId,
          errorName: errorName(err),
        });
        return internalError();
      }

      // Named fields only: never summary or details. No level key on resolve.
      const fields: Record<string, unknown> = {
        eventId: incident.eventId,
        action: incident.action,
        dedupKey: incident.dedupKey,
      };
      if (incident.action === "open") {
        fields["level"] = incident.level;
      }
      logInfo("incident_event_received", fields);

      return respond(202, { accepted: true, eventId: incident.eventId });
    } catch (err) {
      logError("incident_event_unhandled", { errorName: errorName(err) });
      return internalError();
    }
  };
}
