// Ack API HTTP shell, see design.md "Ack API" status table. IAM auth is enforced by API Gateway (5.9).
// A second route for signed-in web users carries JWT claims; it forces channel `web` (control-room-ui 11.2, 11.3, 11.8).
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { logError, logInfo, logWarn } from "../shared/log";
import type { AckChannel } from "../engine/table";
import type { AckResult, TierHint } from "./ack";

export interface AckHandlerDeps {
  readonly recordAck: (incidentId: string, channel: AckChannel, hint?: TierHint) => Promise<AckResult>;
}

const HEADERS = { "content-type": "application/json" } as const;
const MAX_BODY_BYTES = 4096;
const INCIDENT_ID = /^[A-Za-z0-9_-]{1,80}$/;

function respond(statusCode: number, body: Record<string, unknown>): APIGatewayProxyStructuredResultV2 {
  return { statusCode, headers: { ...HEADERS }, body: JSON.stringify(body) };
}

function badRequest(): APIGatewayProxyStructuredResultV2 {
  logWarn("ack_rejected", { code: "bad_request" });
  return respond(400, { result: "bad_request" });
}

/** True when API Gateway attached JWT claims, which only the signed-in route does. The IAM route has none. */
function hasJwtClaims(event: APIGatewayProxyEventV2): boolean {
  const claims = (event.requestContext as { authorizer?: { jwt?: { claims?: unknown } } } | undefined)?.authorizer?.jwt
    ?.claims;
  return typeof claims === "object" && claims !== null;
}

function parseRequest(
  event: APIGatewayProxyEventV2,
  jwt: boolean,
): { incidentId: string; channel: AckChannel; hint?: TierHint; forced?: boolean } | undefined {
  if (event.body === undefined || event.body === null) return undefined;
  let text = event.body;
  if (event.isBase64Encoded) text = Buffer.from(text, "base64").toString("utf8");
  if (Buffer.byteLength(text, "utf8") > MAX_BODY_BYTES) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const { incidentId, channel, tier } = value as Record<string, unknown>;
  if (typeof incidentId !== "string" || !INCIDENT_ID.test(incidentId)) return undefined;
  // JWT route: the body channel is ignored, even when present or invalid (11.3, 11.8).
  if (!jwt && channel !== "web" && channel !== "phone") return undefined;
  const resolved: AckChannel = jwt ? "web" : (channel as AckChannel);
  const forced = jwt && "channel" in value;
  if (!("tier" in value) || tier === undefined) return forced ? { incidentId, channel: resolved, forced } : { incidentId, channel: resolved };
  const hint: TierHint = tier === 1 || tier === 2 ? tier : "invalid";
  return forced ? { incidentId, channel: resolved, hint, forced } : { incidentId, channel: resolved, hint };
}

export function createAckHandler(
  deps: AckHandlerDeps,
): (event: APIGatewayProxyEventV2) => Promise<APIGatewayProxyStructuredResultV2> {
  return async (event) => {
    const request = parseRequest(event, hasJwtClaims(event));
    if (request === undefined) return badRequest();
    if (request.forced === true) logInfo("ack_channel_forced", { incidentId: request.incidentId });
    try {
      const outcome = request.hint === undefined
        ? await deps.recordAck(request.incidentId, request.channel)
        : await deps.recordAck(request.incidentId, request.channel, request.hint);
      switch (outcome.result) {
        case "acked":
          logInfo("ack_recorded", {
            incidentId: request.incidentId,
            tier: outcome.tier,
            channel: outcome.channel,
          });
          return respond(200, { result: "acked", tier: outcome.tier, channel: outcome.channel });
        case "already_acked":
          return respond(200, { result: "already_acked", tier: outcome.tier, channel: outcome.channel });
        case "not_waiting":
          logWarn("ack_rejected", { code: "not_waiting" });
          return respond(409, { result: "not_waiting" });
        case "bad_request":
          return badRequest();
        case "not_found":
          logWarn("ack_rejected", { code: "not_found" });
          return respond(404, { result: "not_found" });
      }
    } catch (err) {
      logError("engine_step_failed", {
        step: "ack",
        incidentId: request.incidentId,
        errorName: err instanceof Error && err.name ? err.name : "UnknownError",
      });
      return respond(500, { result: "internal_error" });
    }
  };
}
