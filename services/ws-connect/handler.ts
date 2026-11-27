// WebSocket $connect and $disconnect shell, see design.md "Realtime" (9.1).
// The connection item holds nothing but its keys and expiry; the token never reaches this Lambda's logs.
import type { APIGatewayProxyStructuredResultV2, APIGatewayProxyWebsocketEventV2 } from "aws-lambda";
import { logError, logInfo } from "../shared/log";

/** Connection lifetime: product behaviour fixed by requirement 9.1. */
export const CONNECTION_TTL_SECONDS = 2 * 60 * 60;
export const CONNECTION_PK = "CONN";

export interface ConnectionStore {
  /** Writes `{ pk: "CONN", sk: connectionId, expiresAt }` (epoch seconds). */
  put(connectionId: string, expiresAt: number): Promise<void>;
  delete(connectionId: string): Promise<void>;
}

export interface WsConnectDeps {
  readonly store: ConnectionStore;
  /** Epoch milliseconds; injectable for tests. */
  readonly now?: () => number;
}

export function createWsConnectHandler(
  deps: WsConnectDeps,
): (event: APIGatewayProxyWebsocketEventV2) => Promise<APIGatewayProxyStructuredResultV2> {
  const now = deps.now ?? Date.now;
  return async (event) => {
    const { connectionId, eventType } = event.requestContext;
    try {
      if (eventType === "CONNECT") {
        await deps.store.put(connectionId, Math.floor(now() / 1000) + CONNECTION_TTL_SECONDS);
        logInfo("ws_connected", { connectionId });
      } else if (eventType === "DISCONNECT") {
        await deps.store.delete(connectionId);
        logInfo("ws_disconnected", { connectionId });
      }
      return { statusCode: 200 };
    } catch (err) {
      logError("ws_connection_failed", {
        step: eventType === "DISCONNECT" ? "delete" : "put",
        connectionId,
        errorName: err instanceof Error && err.name ? err.name : "UnknownError",
      });
      // A failed connect is refused so the browser reconnects; a failed disconnect has no caller to tell,
      // and the item expires by itself.
      return { statusCode: eventType === "DISCONNECT" ? 200 : 500 };
    }
  };
}
