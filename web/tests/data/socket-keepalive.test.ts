import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSocketClient,
  PING_INTERVAL_MS,
  PONG_TIMEOUT_MS,
  RECONNECT_STEPS_MS,
  type SocketLike,
} from "../../src/data/live/socket";

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  closed = false;
  throwOnSend = false;
  send(data: string): void {
    if (this.throwOnSend) throw new Error("not open");
    this.sent.push(data);
  }
  close(): void {
    this.closed = true;
  }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const events: unknown[] = [];
  const statuses: string[] = [];
  let connected = 0;
  const client = createSocketClient({
    wsUrl: "wss://example.test/ws",
    getToken: () => "tok",
    onEvent: (e) => events.push(e),
    onStatus: (s) => statuses.push(s),
    onConnected: () => void connected++,
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
  });
  return { client, sockets, events, statuses, connected: () => connected };
}

const open = async (ctx: ReturnType<typeof setup>) => {
  ctx.client.start();
  await vi.advanceTimersByTimeAsync(0);
  ctx.sockets.at(-1)!.onopen?.();
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("socket keep-alive", () => {
  it("sends {action:ping} every 30 s after open", async () => {
    const c = setup();
    await open(c);
    const s = c.sockets[0]!;
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS - 1);
    expect(s.sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.sent).toEqual([JSON.stringify({ action: "ping" })]);
    s.onmessage?.({ data: JSON.stringify({ type: "pong" }) });
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    expect(s.sent).toHaveLength(2);
  });

  it("a pong in time keeps the socket", async () => {
    const c = setup();
    await open(c);
    const s = c.sockets[0]!;
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    await vi.advanceTimersByTimeAsync(PONG_TIMEOUT_MS - 1);
    s.onmessage?.({ data: JSON.stringify({ type: "pong" }) });
    await vi.advanceTimersByTimeAsync(PONG_TIMEOUT_MS * 2);
    expect(s.closed).toBe(false);
    expect(c.statuses.at(-1)).toBe("connected");
  });

  it("no pong within 10 s closes the socket, reports disconnected and reconnects", async () => {
    const c = setup();
    await open(c);
    const s = c.sockets[0]!;
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS + PONG_TIMEOUT_MS);
    expect(s.closed).toBe(true);
    expect(c.statuses.at(-1)).toBe("disconnected");
    await vi.advanceTimersByTimeAsync(RECONNECT_STEPS_MS[0]!);
    expect(c.sockets).toHaveLength(2);
    c.sockets[1]!.onopen?.();
    expect(c.statuses.at(-1)).toBe("connected");
    expect(c.connected()).toBe(2); // onConnected refetches on every connect
  });

  it("a send that throws takes the same path", async () => {
    const c = setup();
    await open(c);
    c.sockets[0]!.throwOnSend = true;
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    expect(c.sockets[0]!.closed).toBe(true);
    expect(c.statuses.at(-1)).toBe("disconnected");
    await vi.advanceTimersByTimeAsync(RECONNECT_STEPS_MS[0]!);
    expect(c.sockets).toHaveLength(2);
  });

  it("a pong never reaches onEvent", async () => {
    const c = setup();
    await open(c);
    c.sockets[0]!.onmessage?.({ data: JSON.stringify({ type: "pong" }) });
    expect(c.events).toEqual([]);
  });

  it("stop() clears the timers: no ping, no reconnect", async () => {
    const c = setup();
    await open(c);
    const s = c.sockets[0]!;
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS); // ping sent, pong timer armed
    c.client.stop();
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS * 3);
    expect(s.sent).toHaveLength(1);
    expect(c.sockets).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a closed socket stops its pings", async () => {
    const c = setup();
    await open(c);
    const s = c.sockets[0]!;
    s.onclose?.();
    await vi.advanceTimersByTimeAsync(PING_INTERVAL_MS);
    expect(s.sent).toEqual([]);
  });
});
