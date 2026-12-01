/**
 * Live Data_Source (design "Data_Source seam", requirements 1.4, 11.2, 11.5, 11.10, 18.2).
 * The only implementation that uses `fetch`, the Socket and the session. Calls carry the access
 * token of the session; failures come back as typed results, never as thrown errors, so a screen
 * keeps the data it shows (10.7). Ack goes to the signed-in route, which forces channel `web` (11.2).
 */
import type { Session } from "../../auth/session";
import type { WebConfig } from "../../config/load";
import type {
  AckChannel,
  AckOutcome,
  ConnectionStatus,
  ContextReply,
  DataError,
  DataResult,
  DataSource,
  IncidentDetail,
  IncidentList,
  IncidentStatus,
  Review,
  Tier,
  TimelineEvent,
} from "../data-source";
import type { PushedTimelineEvent } from "./parse-message";
import { createSocketClient, type SocketClient, type SocketClientOptions } from "./socket";
import { decodeContext, decodeIncident, decodeList, decodeReview } from "./wire";

export const ACK_PATH = "/v0/web/acks";

export interface LiveSourceOptions {
  readonly config: Pick<WebConfig, "apiUrl" | "wsUrl">;
  readonly session: Pick<Session, "getAccessToken">;
  readonly fetchFn?: typeof fetch;
  /** Test seam: replaces the socket client factory. */
  readonly createSocket?: (options: SocketClientOptions) => SocketClient;
}

export interface LiveSource extends DataSource {
  /** Stops the socket and drops all listeners. */
  dispose(): void;
}

function errorForStatus(status: number): DataError {
  if (status === 401 || status === 403) return { kind: "unauthorized" };
  if (status === 404) return { kind: "not_found" };
  if (status >= 400 && status < 500) return { kind: "bad_request" };
  return { kind: "server" };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTier(value: unknown): value is Tier {
  return value === 1 || value === 2;
}

function isChannel(value: unknown): value is AckChannel {
  return value === "web" || value === "phone";
}

export function createLiveSource(options: LiveSourceOptions): LiveSource {
  const fetchFn = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const makeSocket = options.createSocket ?? createSocketClient;
  const base = options.config.apiUrl.replace(/\/+$/, "");

  type Raw = { readonly status: number; readonly body: unknown } | { readonly network: true };

  async function call(path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<Raw> {
    const token = options.session.getAccessToken();
    const headers: Record<string, string> = { accept: "application/json" };
    if (token !== null) headers["authorization"] = `Bearer ${token}`;
    if (init.body !== undefined) headers["content-type"] = "application/json";
    try {
      const res = await fetchFn(`${base}${path}`, {
        method: init.method,
        headers,
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      let body: unknown;
      try {
        body = JSON.parse(await res.text());
      } catch {
        body = undefined;
      }
      return { status: res.status, body };
    } catch {
      return { network: true };
    }
  }

  async function read<T>(path: string, decoder: (body: unknown) => DataResult<T>): Promise<DataResult<T>> {
    const raw = await call(path, { method: "GET" });
    if ("network" in raw) return { ok: false, error: { kind: "network" } };
    if (raw.status < 200 || raw.status >= 300) return { ok: false, error: errorForStatus(raw.status) };
    if (!isRecord(raw.body)) return { ok: false, error: { kind: "server" } };
    return decoder(raw.body);
  }

  const eventListeners = new Set<(event: TimelineEvent) => void>();
  const connectionListeners = new Set<(status: ConnectionStatus) => void>();
  let status: ConnectionStatus = "disconnected";
  let socket: SocketClient | undefined;
  let disposed = false;

  function setStatus(next: ConnectionStatus): void {
    if (next === status) return;
    status = next;
    for (const listener of [...connectionListeners]) listener(next);
  }

  function ensureSocket(): void {
    if (socket !== undefined || disposed) return;
    socket = makeSocket({
      wsUrl: options.config.wsUrl,
      getToken: () => options.session.getAccessToken() ?? undefined,
      onEvent: (event: PushedTimelineEvent) => {
        for (const listener of [...eventListeners]) listener(event as unknown as TimelineEvent);
      },
      onStatus: setStatus,
      // A change to `connected` already tells callers to refetch (10.3), through subscribeConnection.
      onConnected: () => {},
    });
    socket.start();
  }

  function query(params: Record<string, string | number | undefined>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value));
    const text = search.toString();
    return text === "" ? "" : `?${text}`;
  }

  return {
    listIncidents(q: { status: IncidentStatus; limit?: number }) {
      return read<IncidentList>(`/v0/incidents${query({ status: q.status, limit: q.limit })}`, decodeList);
    },
    getIncident(incidentId) {
      return read<IncidentDetail>(`/v0/incidents/${encodeURIComponent(incidentId)}`, decodeIncident);
    },
    getContext(incidentId, opts) {
      const refresh = opts?.refresh === true ? "1" : undefined;
      return read<ContextReply>(`/v0/incidents/${encodeURIComponent(incidentId)}/context${query({ refresh })}`, decodeContext);
    },
    getReview(q) {
      return read<Review>(`/v0/review${query({ limit: q?.limit })}`, decodeReview);
    },
    async ack(request): Promise<AckOutcome> {
      const body: Record<string, unknown> = { incidentId: request.incidentId };
      if (request.tier !== undefined) body["tier"] = request.tier;
      if (request.channel !== undefined) body["channel"] = request.channel;
      const raw = await call(ACK_PATH, { method: "POST", body });
      if ("network" in raw) return { result: "error", error: { kind: "network" } };
      const reply = isRecord(raw.body) ? raw.body : {};
      const tier = reply["tier"];
      const channel = reply["channel"];
      if (raw.status === 200 && reply["result"] === "acked" && isTier(tier) && isChannel(channel)) {
        return { result: "acked", tier, channel };
      }
      if (raw.status === 200 && reply["result"] === "already_acked" && isTier(tier) && isChannel(channel)) {
        return { result: "already_acked", tier, channel };
      }
      if (raw.status === 409 && reply["result"] === "not_waiting") return { result: "not_waiting" };
      if (raw.status >= 200 && raw.status < 300) return { result: "error", error: { kind: "server" } };
      return { result: "error", error: errorForStatus(raw.status) };
    },
    subscribeEvents(listener) {
      eventListeners.add(listener);
      ensureSocket();
      return () => {
        eventListeners.delete(listener);
      };
    },
    getConnectionStatus: () => status,
    subscribeConnection(listener) {
      connectionListeners.add(listener);
      ensureSocket();
      return () => {
        connectionListeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      socket?.stop();
      socket = undefined;
      eventListeners.clear();
      connectionListeners.clear();
    },
  };
}
