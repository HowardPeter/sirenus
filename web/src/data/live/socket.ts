/**
 * Socket client of the live source (design "Realtime", 10.3, 10.4, 10.5).
 * Token in the query string; fixed reconnect steps, no jitter; every raw message goes
 * through the parser; every (re)connect tells the caller to refetch.
 */
import type { ConnectionStatus } from "../data-source";
import { parseMessage, type PushedTimelineEvent } from "./parse-message";

/** Delays in ms for attempts 0, 1, 2, ...; the last step repeats (10.4). */
export const RECONNECT_STEPS_MS: readonly number[] = [1000, 2000, 5000, 10000, 30000];

export function reconnectDelayMs(attempt: number): number {
  const index = Number.isInteger(attempt) && attempt > 0 ? attempt : 0;
  return RECONNECT_STEPS_MS[Math.min(index, RECONNECT_STEPS_MS.length - 1)]!;
}

/** The subset of the browser WebSocket the client uses. */
export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((message: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(): void;
}
/** Keep-alive: ping the server this often once connected, and drop the socket if no pong follows in time. */
export const PING_INTERVAL_MS = 30_000;
export const PONG_TIMEOUT_MS = 10_000;
const PING_MESSAGE = JSON.stringify({ action: "ping" });

function isPong(data: unknown): boolean {
  if (typeof data !== "string") return false;
  try {
    return (JSON.parse(data) as { type?: unknown } | null)?.type === "pong";
  } catch {
    return false;
  }
}

export interface SocketClientOptions {
  readonly wsUrl: string;
  /** Current access token, read at each connect; undefined means no session yet. */
  readonly getToken: () => string | undefined | Promise<string | undefined>;
  /** Called with a pushed event after parsing. */
  readonly onEvent: (event: PushedTimelineEvent) => void;
  readonly onStatus: (status: ConnectionStatus) => void;
  /** Called on every (re)connect; the caller refetches the open list and incidents on screen (10.3). */
  readonly onConnected: () => void;
  readonly createSocket?: (url: string) => SocketLike;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
}

export interface SocketClient {
  start(): void;
  stop(): void;
}

export function buildSocketUrl(wsUrl: string, token: string): string {
  const url = new URL(wsUrl);
  url.searchParams.set("token", token);
  return url.toString();
}

export function createSocketClient(options: SocketClientOptions): SocketClient {
  const create = options.createSocket ?? ((url: string) => new WebSocket(url) as unknown as SocketLike);
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>));

  let running = false;
  let attempt = 0;
  let socket: SocketLike | undefined;
  let timer: unknown;
  let pingTimer: unknown;
  let pongTimer: unknown;
  // Guards against a stale socket or token lookup acting after stop or a newer connect.
  let generation = 0;

  function clearKeepAlive(): void {
    if (pingTimer !== undefined) clearTimer(pingTimer);
    if (pongTimer !== undefined) clearTimer(pongTimer);
    pingTimer = undefined;
    pongTimer = undefined;
  }

  function scheduleReconnect(): void {
    if (!running) return;
    options.onStatus("disconnected");
    const delay = reconnectDelayMs(attempt);
    attempt += 1;
    timer = setTimer(() => {
      timer = undefined;
      void connect();
    }, delay);
  }

  async function connect(): Promise<void> {
    if (!running) return;
    const mine = ++generation;
    options.onStatus("connecting");
    let token: string | undefined;
    try {
      token = await options.getToken();
    } catch {
      token = undefined;
    }
    if (!running || mine !== generation) return;
    if (token === undefined || token.length === 0) {
      scheduleReconnect();
      return;
    }
    let current: SocketLike;
    try {
      current = create(buildSocketUrl(options.wsUrl, token));
    } catch {
      scheduleReconnect();
      return;
    }
    socket = current;
    current.onopen = () => {
      if (mine !== generation) return;
      attempt = 0;
      options.onStatus("connected");
      options.onConnected();
      schedulePing();
    };
    current.onmessage = (message) => {
      if (mine !== generation) return;
      if (isPong(message.data)) {
        if (pongTimer !== undefined) clearTimer(pongTimer);
        pongTimer = undefined;
        return;
      }
      const event = parseMessage(message.data);
      if (event !== undefined) options.onEvent(event);
    };
    let ended = false;
    const end = () => {
      if (ended || mine !== generation) return;
      ended = true;
      clearKeepAlive();
      socket = undefined;
      scheduleReconnect();
    };
    // A dead socket never fires onclose, so close it ourselves and take the normal end path.
    const dropDead = () => {
      if (ended || mine !== generation) return;
      current.onopen = current.onmessage = current.onclose = current.onerror = null;
      try {
        current.close();
      } catch {
        /* ignore */
      }
      end();
    };
    function schedulePing(): void {
      pingTimer = setTimer(() => {
        if (ended || mine !== generation) return;
        try {
          current.send(PING_MESSAGE);
        } catch {
          dropDead();
          return;
        }
        pongTimer = setTimer(dropDead, PONG_TIMEOUT_MS);
        schedulePing();
      }, PING_INTERVAL_MS);
    }
    current.onclose = end;
    current.onerror = end;
  }

  return {
    start() {
      if (running) return;
      running = true;
      attempt = 0;
      void connect();
    },
    stop() {
      running = false;
      generation += 1;
      if (timer !== undefined) clearTimer(timer);
      timer = undefined;
      clearKeepAlive();
      const current = socket;
      socket = undefined;
      if (current !== undefined) {
        current.onopen = current.onmessage = current.onclose = current.onerror = null;
        current.close();
      }
      options.onStatus("disconnected");
    },
  };
}
