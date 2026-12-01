import { describe, expect, it, vi } from "vitest";
import type { TimelineEvent } from "../../src/data/data-source";
import { HEARTBEAT_TICK } from "../../src/light/heartbeat-protocol";
import {
  createPhoneRelay,
  PHONE_CHANNEL_NAME,
  PHONE_LOCK_NAME,
  RELAY_HEARTBEAT_INTERVAL_MS,
  type PhoneRelayOptions,
  type RelayChannel,
  type RelayLockManager,
  type RelayWorker,
} from "../../src/virtual-phone/relay";

/** Fake `navigator.locks`: one holder per name; the next queued request is granted on release. */
function createFakeLocks() {
  const queue: Array<{ signal: AbortSignal; cb: () => Promise<void>; reject: (e: unknown) => void }> = [];
  let held = false;
  const grantNext = (): void => {
    if (held) return;
    const next = queue.shift();
    if (!next) return;
    held = true;
    void next.cb().finally(() => {
      held = false;
      grantNext();
    });
  };
  const locks: RelayLockManager & { names: string[] } = {
    names: [],
    request(name, options, cb) {
      locks.names.push(name);
      return new Promise((resolve, reject) => {
        const entry = { signal: options.signal, cb: () => cb().then(resolve), reject };
        options.signal.addEventListener("abort", () => {
          const i = queue.indexOf(entry);
          if (i >= 0) {
            queue.splice(i, 1);
            reject(new DOMException("aborted", "AbortError"));
          }
        });
        queue.push(entry);
        grantNext();
      });
    },
  };
  return locks;
}

function createFakeChannel(): RelayChannel & { sent: unknown[]; closed: boolean; emit(data: unknown): void } {
  const listeners = new Set<(e: { data: unknown }) => void>();
  return {
    sent: [],
    closed: false,
    postMessage(m) {
      this.sent.push(m);
    },
    addEventListener(_t, l) {
      listeners.add(l);
    },
    removeEventListener(_t, l) {
      listeners.delete(l);
    },
    close() {
      this.closed = true;
    },
    emit(data) {
      for (const l of [...listeners]) l({ data });
    },
  };
}

function createFakeWorker() {
  let listener: ((e: { data: unknown }) => void) | undefined;
  const worker = {
    commands: [] as unknown[],
    terminated: false,
    postMessage(c: unknown) {
      worker.commands.push(c);
    },
    addEventListener(_t: "message", l: (e: { data: unknown }) => void) {
      listener = l;
    },
    terminate() {
      worker.terminated = true;
    },
    tick() {
      listener?.({ data: HEARTBEAT_TICK });
    },
  };
  return worker satisfies RelayWorker;
}

const call: TimelineEvent = {
  type: "call_requested",
  incidentId: "inc-1",
  seq: 3,
  at: "2026-11-27T09:15:04.000Z",
  tier: 1,
  name: "Alex",
  role: "Primary on-call",
} as TimelineEvent;

function setup(timelines: readonly TimelineEvent[][] = [], locks = createFakeLocks()) {
  const channels: ReturnType<typeof createFakeChannel>[] = [];
  const workers: ReturnType<typeof createFakeWorker>[] = [];
  const names: string[] = [];
  const options: PhoneRelayOptions = {
    source: { subscribeEvents: () => () => undefined, ack: async () => ({ result: "not_waiting" }) },
    getOpenTimelines: () => timelines,
    audioUrl: "https://audio.example.test",
    getAccessToken: () => null,
    createChannel: (name) => {
      names.push(name);
      const c = createFakeChannel();
      channels.push(c);
      return c;
    },
    createWorker: () => {
      const w = createFakeWorker();
      workers.push(w);
      return w;
    },
    locks,
  };
  return { options, channels, workers, names, locks };
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

describe("Phone_Relay lock (8.1, 8.2)", () => {
  it("lets only one of two tabs run the relay, under the fixed lock name", async () => {
    const locks = createFakeLocks();
    const a = setup([], locks);
    const b = setup([], locks);
    createPhoneRelay(a.options).start();
    createPhoneRelay(b.options).start();
    await flush();
    expect(locks.names).toEqual([PHONE_LOCK_NAME, PHONE_LOCK_NAME]);
    expect(a.channels).toHaveLength(1);
    expect(a.names).toEqual([PHONE_CHANNEL_NAME]);
    expect(b.channels).toHaveLength(0);
    expect(b.workers).toHaveLength(0);
  });

  it("releases on stop: channel closed, worker stopped, next tab runs and announces itself", async () => {
    const locks = createFakeLocks();
    const a = setup([], locks);
    const b = setup([], locks);
    const relayA = createPhoneRelay(a.options);
    relayA.start();
    await flush();
    createPhoneRelay(b.options).start();
    await flush();
    expect(b.channels).toHaveLength(0);

    relayA.stop();
    await flush();
    expect(a.channels[0]?.closed).toBe(true);
    expect(a.workers[0]?.commands).toContainEqual({ type: "stop" });
    expect(a.workers[0]?.terminated).toBe(true);
    expect(b.channels).toHaveLength(1);
    expect(b.channels[0]?.sent[0]).toEqual({ kind: "heartbeat" });
  });

  it("opens nothing when stopped before the lock is granted", async () => {
    const locks = createFakeLocks();
    const a = setup([], locks);
    const b = setup([], locks);
    createPhoneRelay(a.options).start();
    const relayB = createPhoneRelay(b.options);
    relayB.start();
    relayB.stop();
    await flush();
    expect(b.channels).toHaveLength(0);
  });
});

describe("Phone_Relay hello reply (7.2, 12.1, 12.2)", () => {
  it("replies with the Current_Call when one is open", async () => {
    const s = setup([[call]]);
    createPhoneRelay(s.options).start();
    await flush();
    const channel = s.channels[0]!;
    channel.emit({ kind: "hello" });
    expect(channel.sent.at(-1)).toEqual({
      kind: "hello-reply",
      call: {
        type: "call_requested",
        incidentId: "inc-1",
        at: "2026-11-27T09:15:04.000Z",
        tier: 1,
        name: "Alex",
        role: "Primary on-call",
      },
    });
  });

  it("replies with no call when the call has ended", async () => {
    const acked = { type: "acked", incidentId: "inc-1", seq: 4, at: "2026-11-27T09:15:20.000Z", tier: 1 } as TimelineEvent;
    const s = setup([[call, acked]]);
    createPhoneRelay(s.options).start();
    await flush();
    s.channels[0]!.emit({ kind: "hello" });
    expect(s.channels[0]!.sent.at(-1)).toEqual({ kind: "hello-reply" });
  });

  it("replies with no call when no timeline is open", async () => {
    const s = setup([]);
    createPhoneRelay(s.options).start();
    await flush();
    s.channels[0]!.emit({ kind: "hello" });
    expect(s.channels[0]!.sent.at(-1)).toEqual({ kind: "hello-reply" });
  });

  it("ignores a malformed message with no reply (8.7)", async () => {
    const s = setup([[call]]);
    createPhoneRelay(s.options).start();
    await flush();
    const before = s.channels[0]!.sent.length;
    s.channels[0]!.emit({ kind: "hello", extra: 1 });
    s.channels[0]!.emit({ kind: "nope" });
    s.channels[0]!.emit("hello");
    expect(s.channels[0]!.sent).toHaveLength(before);
  });
});

describe("Phone_Relay heartbeat (7.7, 7.9)", () => {
  it("starts the worker at a 4 s period, under the 5 s promise", async () => {
    expect(RELAY_HEARTBEAT_INTERVAL_MS).toBe(4000);
    const s = setup();
    createPhoneRelay(s.options).start();
    await flush();
    expect(s.workers[0]!.commands).toEqual([{ type: "start", intervalMs: 4000 }]);
  });

  it("posts one heartbeat per worker tick, after one at takeover", async () => {
    const s = setup();
    createPhoneRelay(s.options).start();
    await flush();
    const channel = s.channels[0]!;
    expect(channel.sent).toEqual([{ kind: "heartbeat" }]);
    s.workers[0]!.tick();
    s.workers[0]!.tick();
    expect(channel.sent).toEqual([{ kind: "heartbeat" }, { kind: "heartbeat" }, { kind: "heartbeat" }]);
  });
});

describe("Phone_Relay ack request (8.5)", () => {
  it("acks with channel phone and the Incident_Id only, then replies with the result", async () => {
    const s = setup();
    const ack = vi.fn(async () => ({ result: "acked", tier: 1, channel: "phone" }) as const);
    createPhoneRelay({ ...s.options, source: { subscribeEvents: () => () => undefined, ack } }).start();
    await flush();
    s.channels[0]!.emit({ kind: "ack-request", requestId: "r1", incidentId: "inc-1" });
    await flush();
    expect(ack).toHaveBeenCalledWith({ incidentId: "inc-1", channel: "phone" });
    expect(s.channels[0]!.sent.at(-1)).toEqual({ kind: "ack-result", requestId: "r1", result: "acked" });
  });
});
