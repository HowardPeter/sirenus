// Shell tests: main() wired to the real MQTT connection loop, with a fake MQTT client, a fake SSM
// reader, fake sinks and fake timers. Requirements 4.3-4.7, 6.7, 6.8, 7.2, 8.4, 9.1-9.3, 9.7, 9.8, 10.3, 10.4.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { main, type MainDeps } from "../../src/main.ts";
import { startMqttConnection, type MqttClientLike } from "../../src/io/mqtt.ts";

const OUTPUTS = {
  region: "us-east-1",
  iot_endpoint: "example-ats.iot.us-east-1.amazonaws.com",
  signal_topic: "sirenus/dev/signal",
  beacon_devices: ["dev-sim-1"],
  device_param_prefix: "/sirenus/dev/device",
};

const msg = (level: number, seq: number, incidentId = "inc-1") =>
  Buffer.from(JSON.stringify({ schemaVersion: "0", level, incidentId, seq, at: "2026-11-19T08:15:42.317Z" }));
const EMPTY = Buffer.alloc(0);

class FakeClient implements MqttClientLike {
  handlers: Record<string, Array<(...a: any[]) => void>> = {};
  subscribeCalls: Array<{ topic: string; opts: unknown }> = [];
  subCb?: (err: unknown, granted?: ReadonlyArray<{ qos: number }> | null) => void;
  ended = 0;
  publish = vi.fn(); // not part of MqttClientLike; must never be called
  on(event: string, fn: (...a: any[]) => void): this {
    (this.handlers[event] ??= []).push(fn);
    return this;
  }
  subscribe(topic: string, opts: { qos: 1 }, cb: FakeClient["subCb"]): void {
    this.subscribeCalls.push({ topic, opts });
    this.subCb = cb;
  }
  end(_force: boolean, cb?: () => void): void {
    this.ended++;
    cb?.();
  }
  emit(event: string, ...args: unknown[]): void {
    for (const h of this.handlers[event] ?? []) h(...args);
  }
  connect(): void {
    this.emit("connect");
  }
  grant(): void {
    this.subCb?.(null, [{ qos: 1 }]);
  }
  deny(): void {
    this.subCb?.(null, [{ qos: 128 }]);
  }
  message(payload: Uint8Array, retain = false): void {
    this.emit("message", "sirenus/dev/signal", payload, { retain });
  }
}

interface Harness {
  clients: FakeClient[];
  out: string[];
  err: string[];
  exits: number[];
  signal: () => void;
  deps: MainDeps;
  creds: ReturnType<typeof vi.fn>;
  pendingOutDone: Array<() => void>;
}

function setup(argv: string[], opts: { manualFlush?: boolean; credsPending?: boolean } = {}): Harness & {
  resolveCreds: () => void;
  run: Promise<void>;
} {
  const clients: FakeClient[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const exits: number[] = [];
  const pendingOutDone: Array<() => void> = [];
  let signalHandler: () => void = () => {};
  let resolveCreds: () => void = () => {};
  const creds = vi.fn(() =>
    opts.credsPending
      ? new Promise<{ cert: string; key: string }>((r) => {
          resolveCreds = () => r({ cert: "CERT", key: "KEY" });
        })
      : Promise.resolve({ cert: "CERT", key: "KEY" }),
  );
  const deps: MainDeps = {
    argv,
    sinks: {
      out(line, done) {
        out.push(line);
        if (opts.manualFlush && done) pendingOutDone.push(done);
        else done?.();
      },
      err(line, done) {
        err.push(line);
        done?.();
      },
    },
    stdoutIsTty: false,
    now: () => Date.now(),
    readTextFile: (p) => (typeof p === "string" ? JSON.stringify(OUTPUTS) : readFileSync(p, "utf8")),
    readCredentials: creds as unknown as MainDeps["readCredentials"],
    startConnection: (cfg) =>
      startMqttConnection({
        ...cfg,
        connectFn: () => {
          const c = new FakeClient();
          clients.push(c);
          return c;
        },
      }),
    onSignal: (h) => {
      signalHandler = h;
    },
    setTimer: (fn, ms) => setTimeout(fn, ms),
    clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    exit: (code) => {
      exits.push(code);
    },
  };
  const run = main(deps);
  return { clients, out, err, exits, signal: () => signalHandler(), deps, creds, pendingOutDone, resolveCreds: () => resolveCreds(), run };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("connection and Ready", () => {
  it("is Ready only after the subscription grant, not after connect (4.3, 7.2)", async () => {
    const h = setup(["probe"]);
    await h.run;
    const c = h.clients[0]!;
    c.connect();
    expect(c.subscribeCalls).toEqual([{ topic: "sirenus/dev/signal", opts: { qos: 1 } }]);
    expect(h.out).toEqual([]);
    c.grant();
    expect(h.out).toEqual(['{"event":"ready","thing":"dev-sim-1"}']);
  });

  it("queues a message that arrives before the grant and handles it after Ready (7.2)", async () => {
    const h = setup(["probe"]);
    await h.run;
    const c = h.clients[0]!;
    c.connect();
    c.message(msg(2, 2), true);
    expect(h.out).toEqual([]);
    c.grant();
    expect(h.out).toHaveLength(2);
    expect(JSON.parse(h.out[0]!).event).toBe("ready");
    expect(JSON.parse(h.out[1]!)).toMatchObject({ event: "level", level: 2, seq: 2, retained: true });
  });

  it("rejected grant: one stderr line, no stdout, no offline line, then retry after the fixed delay (4.6, 6.7, 8.4, 10.4)", async () => {
    const h = setup(["probe"]);
    await h.run;
    const c = h.clients[0]!;
    c.connect();
    c.message(msg(2, 2)); // queued, must never leak
    c.deny();
    c.emit("close"); // the connection closing after a rejection is not a loss after Ready
    expect(h.out).toEqual([]);
    expect(h.err).toHaveLength(1);
    expect(h.clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(4999);
    expect(h.clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.clients).toHaveLength(2);
    expect(h.out).toEqual([]);
  });

  it("failed connect: one stderr line, stdout empty, no offline event, retry after exactly 5 s (4.4, 4.5, 8.4)", async () => {
    const h = setup(["probe"]);
    await h.run;
    const c = h.clients[0]!;
    c.emit("error", Object.assign(new Error("boom"), { code: "ECONNREFUSED" }));
    c.emit("close");
    expect(h.err).toHaveLength(1);
    expect(h.out).toEqual([]);
    await vi.advanceTimersByTimeAsync(4999);
    expect(h.clients).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.clients).toHaveLength(2);
  });

  it("failed connect writes the stderr line in show mode too, and nothing on stdout (4.5)", async () => {
    const h = setup(["show"]);
    await h.run;
    h.clients[0]!.emit("error", new Error("tls"));
    expect(h.err).toHaveLength(1);
    expect(h.out).toEqual([]);
  });

  it("loss after Ready writes offline, reconnects after 5 s, re-subscribes and is Ready again; retained re-delivery prints no second level line (4.3, 4.4, 7.2, 8.4)", async () => {
    const h = setup(["probe"]);
    await h.run;
    const c1 = h.clients[0]!;
    c1.connect();
    c1.grant();
    c1.message(msg(2, 2), true);
    c1.emit("close");
    expect(h.out.map((l) => JSON.parse(l).event)).toEqual(["ready", "level", "offline"]);
    await vi.advanceTimersByTimeAsync(5000);
    const c2 = h.clients[1]!;
    c2.connect();
    expect(c2.subscribeCalls).toEqual([{ topic: "sirenus/dev/signal", opts: { qos: 1 } }]);
    c2.grant();
    c2.message(msg(2, 2), true);
    expect(h.out.map((l) => JSON.parse(l).event)).toEqual(["ready", "level", "offline", "ready"]);
  });

  it("never publishes (4.7)", async () => {
    const h = setup(["probe"]);
    await h.run;
    const c = h.clients[0]!;
    c.connect();
    c.grant();
    c.message(msg(1, 1));
    c.emit("close");
    await vi.advanceTimersByTimeAsync(5000);
    for (const client of h.clients) expect(client.publish).not.toHaveBeenCalled();
  });
});

describe("probe run control", () => {
  it("Timeout after Ready closes the connection and exits 0 (9.1)", async () => {
    const h = setup(["probe", "--timeout", "30"]);
    await h.run;
    const c = h.clients[0]!;
    c.connect();
    c.grant();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(h.exits).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.exits).toEqual([0]);
    expect(c.ended).toBeGreaterThan(0);
    expect(h.err).toEqual([]);
  });

  it("Timeout before Ready: stderr line, empty stdout, exit 1 (10.3, 10.4)", async () => {
    const h = setup(["probe", "--timeout", "5"]);
    await h.run;
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.exits).toEqual([1]);
    expect(h.err).toHaveLength(1);
    expect(h.out).toEqual([]);
    expect(h.clients[0]!.ended).toBeGreaterThan(0);
  });

  it("Timeout counts SSM time: a slow credential read still hits the Timeout without a connection (10.3)", async () => {
    const h = setup(["probe", "--timeout", "5"], { credsPending: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(h.exits).toEqual([1]);
    expect(h.out).toEqual([]);
    h.resolveCreds();
    await h.run;
    expect(h.clients).toHaveLength(0);
  });

  it("a signal exits 0 in probe, also during startup, with no connection made (9.2)", async () => {
    const h = setup(["probe"], { credsPending: true });
    h.signal();
    await flush();
    h.resolveCreds();
    await h.run;
    expect(h.exits).toEqual([0]);
    expect(h.clients).toHaveLength(0);
    expect(h.out).toEqual([]);
  });

  it("a signal after Ready exits 0 and closes the connection (9.2)", async () => {
    const h = setup(["probe"]);
    await h.run;
    const c = h.clients[0]!;
    c.connect();
    c.grant();
    h.signal();
    await flush();
    expect(h.exits).toEqual([0]);
    expect(c.ended).toBeGreaterThan(0);
  });

  it("nothing is written after the exit decision (10.4)", async () => {
    const h = setup(["probe", "--timeout", "5"]);
    await h.run;
    await vi.advanceTimersByTimeAsync(5000);
    const c = h.clients[0]!;
    c.connect();
    c.grant();
    c.message(msg(2, 2));
    expect(h.out).toEqual([]);
    expect(h.exits).toEqual([1]);
  });
});

describe("show mode", () => {
  it("a signal exits 0, also during startup (6.8)", async () => {
    const h = setup(["show"], { credsPending: true });
    h.signal();
    await flush();
    h.resolveCreds();
    await h.run;
    expect(h.exits).toEqual([0]);
    expect(h.clients).toHaveLength(0);
  });

  it("prints an offline line only for a loss after Ready (6.7)", async () => {
    const h = setup(["show"]);
    await h.run;
    const c1 = h.clients[0]!;
    c1.connect();
    c1.grant();
    expect(h.out).toHaveLength(1); // connected line
    c1.emit("close");
    expect(h.out).toHaveLength(2);
    expect(h.out[1]).toMatch(/offline/i);
  });

  it("has no Timeout timer: no exit however long it runs", async () => {
    const h = setup(["show"]);
    await h.run;
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(h.exits).toEqual([]);
  });
});

describe("retained mode", () => {
  it("first message wins: one level line, exit 0 (9.3)", async () => {
    const h = setup(["retained"]);
    await h.run;
    const c = h.clients[0]!;
    c.connect();
    c.message(msg(2, 2), true); // queued before the grant
    c.message(msg(3, 6), true);
    c.grant();
    await flush();
    expect(h.out).toHaveLength(1);
    expect(JSON.parse(h.out[0]!)).toMatchObject({ event: "level", level: 2, seq: 2, retained: true });
    expect(h.exits).toEqual([0]);
    expect(c.ended).toBeGreaterThan(0);
  });

  it("a second message in the same tick is discarded after the first (9.3)", async () => {
    const h = setup(["retained"]);
    await h.run;
    const c = h.clients[0]!;
    c.connect();
    c.grant();
    c.message(msg(1, 1), true);
    c.message(msg(2, 2), true);
    await flush();
    expect(h.out).toHaveLength(1);
    expect(JSON.parse(h.out[0]!).level).toBe(1);
  });

  it("an empty first message writes no-signal; an invalid one writes invalid (9.5, 9.6)", async () => {
    const a = setup(["retained"]);
    await a.run;
    a.clients[0]!.connect();
    a.clients[0]!.grant();
    a.clients[0]!.message(EMPTY, true);
    await flush();
    expect(a.out).toEqual(['{"event":"no-signal"}']);
    expect(a.exits).toEqual([0]);

    const b = setup(["retained"]);
    await b.run;
    b.clients[0]!.connect();
    b.clients[0]!.grant();
    b.clients[0]!.message(Buffer.from("not json"), true);
    await flush();
    expect(b.out).toEqual(['{"event":"invalid"}']);
  });

  it("flushes the line before the process exits (9.3)", async () => {
    const h = setup(["retained"], { manualFlush: true });
    await h.run;
    const c = h.clients[0]!;
    c.connect();
    c.grant();
    c.message(msg(2, 2), true);
    await flush();
    expect(h.out).toHaveLength(1);
    expect(h.exits).toEqual([]); // write not yet flushed on the pipe
    h.pendingOutDone.forEach((d) => d());
    await flush();
    expect(h.exits).toEqual([0]);
  });

  it("Ready but no message within the Timeout: stderr line, empty stdout, exit 1 (9.7)", async () => {
    const h = setup(["retained", "--timeout", "10"]);
    await h.run;
    const c = h.clients[0]!;
    c.connect();
    c.grant();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.exits).toEqual([1]);
    expect(h.err).toHaveLength(1);
    expect(h.out).toEqual([]);
  });

  it("never Ready within the Timeout: a different stderr line from 9.7, exit 1, empty stdout (10.3, 10.4)", async () => {
    const never = setup(["retained", "--timeout", "10"]);
    await never.run;
    await vi.advanceTimersByTimeAsync(10_000);

    const empty = setup(["retained", "--timeout", "10"]);
    await empty.run;
    empty.clients[0]!.connect();
    empty.clients[0]!.grant();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(never.exits).toEqual([1]);
    expect(never.out).toEqual([]);
    expect(never.err).toHaveLength(1);
    expect(never.err[0]).not.toBe(empty.err[0]);
  });

  it("a signal after Ready exits 1 with empty stdout (9.8)", async () => {
    const h = setup(["retained"]);
    await h.run;
    h.clients[0]!.connect();
    h.clients[0]!.grant();
    h.signal();
    await flush();
    expect(h.exits).toEqual([1]);
    expect(h.out).toEqual([]);
  });

  it("a signal during startup exits 1 with empty stdout and no connection (9.8)", async () => {
    const h = setup(["retained"], { credsPending: true });
    h.signal();
    await flush();
    h.resolveCreds();
    await h.run;
    expect(h.exits).toEqual([1]);
    expect(h.out).toEqual([]);
    expect(h.clients).toHaveLength(0);
  });
});
