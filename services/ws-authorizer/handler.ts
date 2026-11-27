// WebSocket $connect REQUEST authorizer, see design.md "Realtime" (9.2).
// The token arrives as `?token=` because browsers cannot set headers. It is never logged:
// denials carry a reason code only, and no event field or error message is written out.
import type { APIGatewayAuthorizerResult, APIGatewayRequestAuthorizerEvent } from "aws-lambda";
import { logWarn } from "../shared/log";

export type DenyReason = "missing_token" | "invalid_token";

export interface WsAuthorizerDeps {
  /** Resolves when the access token is valid for this pool and client; rejects otherwise. */
  readonly verify: (token: string) => Promise<unknown>;
}

function policy(effect: "Allow" | "Deny", resource: string, principalId: string): APIGatewayAuthorizerResult {
  return {
    principalId,
    policyDocument: {
      Version: "2012-10-17",
      Statement: [{ Action: "execute-api:Invoke", Effect: effect, Resource: resource }],
    },
  };
}

function readSub(payload: unknown): string {
  if (typeof payload === "object" && payload !== null) {
    const sub = (payload as { sub?: unknown }).sub;
    if (typeof sub === "string" && sub.length > 0) return sub;
  }
  return "user";
}

export function createWsAuthorizerHandler(
  deps: WsAuthorizerDeps,
): (event: APIGatewayRequestAuthorizerEvent) => Promise<APIGatewayAuthorizerResult> {
  return async (event) => {
    const resource = event.methodArn;
    const deny = (reason: DenyReason): APIGatewayAuthorizerResult => {
      logWarn("ws_denied", { reason });
      return policy("Deny", resource, "denied");
    };
    const token = event.queryStringParameters?.token;
    if (typeof token !== "string" || token.length === 0) return deny("missing_token");
    try {
      const payload = await deps.verify(token);
      return policy("Allow", resource, readSub(payload));
    } catch {
      // The error text can echo token parts, so it is dropped.
      return deny("invalid_token");
    }
  };
}
