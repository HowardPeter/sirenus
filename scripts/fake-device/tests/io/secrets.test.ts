// Secret-leak tests: every error path runs with a known certificate and key text, and stdout, stderr,
// the exit path and the filesystem are searched for it. Requirements 3.7, 10.2, 10.5.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { main, type MainDeps } from "../../src/main.ts";
import { readDeviceCredentials, type SsmLike } from "../../src/io/ssm.ts";
import { startMqttConnection, type ConnectFn, type MqttClientLike } from "../../src/io/mqtt.ts";

// Known secret text. Distinct markers per secret so a partial leak is also found.
const CERT_BODY = "SECRETCERTBODYq9Zk3vLmN8pX2";
const KEY_BODY = "SECRETKEYBODYw7Rt5yHjB1cD6";
const CERT = `-----BEGIN CERTIFICATE-----\n${CERT_BODY}\n-----END CERTIFICATE-----`;
const KEY = `-----BEGIN RSA PRIVATE KEY-----\n${KEY_BODY}\n-----END RSA PRIVATE KEY-----`;
const SECRET_MARKERS = [CERT_BODY, KEY_BODY, "BEGIN CERTIFICATE", "PRIVATE KEY"];
const LEAKY_MESSAGE = `request failed with Value=${CERT} and ${KEY}`;

const OUTPUTS_PATH = "/virtual/core.json";
const OUTPUTS = JSON.stringify({
  region: "us-east-1",
  iot_endpoint: "example-ats.iot.us-east-1.amazonaws.com",
  signal_topic: "sirenus/dev/beacon/signal",
  beacon_devices: ["sirenus-dev-sim-1"],
  device_param_prefix: "/sirenus/dev/beacon",
});
const VALID_PAYLOAD = JSON.stringify({
  schemaVersion: "0",
  level: 2,
  incidentId: "inc-0mhj3k2a1-4f9c2b7e1d0a8c6b5e3f",
  seq: 2,
  at: "2026-11-19T08:15:42.317Z",
});

const START = Date.now() - 1000;

class LeakyError extends Error {
  code: string;
  constructor(code: string, message = LEAKY_MESSAGE) {
    super(message);
    this.name = code;
    this.code = code;
  }
}

type Listener = (...args: any[]) => void;

/** Fake MQTT client. `onConnect` decides what the broker does on connect. */
class FakeClient implements MqttClientLike {
  listeners = new Map<string, Listener[]>();
  published = 0;
  constructor(script: (c: FakeClient) => void) {
    queueMicrotask(() => script(this));
  }
  on(event: string, fn: Listener): this {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), fn]);
    return this;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const fn of this.listeners.get(event) ?? []) fn(...args);
  }
  subscribe(_t: string, _o: { qos: 1 }, cb: (err: unknown, granted?: Array<{ qos: number }>) => void): void {
    this.subscribeCb(cb);
  }
  subscribeCb: (cb: (err: unknown, granted?: Array<{ qos: number }>) => void) => void = (cb) => cb(null, [{ qos: 1 }]);
  end(_force: boolean, cb?: () => void): void {
    cb?.();
  }
}

interface Scenario {
  argv?: string[];
  files?: Record<string, string>;
  ssm?: SsmLike;
  readCredentials?: MainDeps["readCredentials"];
  connectFn?: ConnectFn;
  /** Runs after the run started; ends by firing the signal or timer. */
  drive?: (h: Harness) => Promise<void> | void;
}

interface Harness {
  fireSignal(): void;
  fireTimer(): void;
  tick(): Promise<void>;
}

interface Result {
  stdout: string[];
  stderr: string[];
  code: number;
}

const goodSsm: SsmLike = {
  async send(cmd) {
    const name = (cmd as unknown as { input: { Name: string } }).input.Name;
    return { Parameter: { Value: name.endsWith("/cert") ? CERT : KEY } };
  },
};

async function run(s: Scenario): Promise<Result> {
  const stdout: string[] = [];
  const stderr: string[] = [];
  let signal: () => void = () => {};
  let timerFn: () => void = () => {};
  let resolveExit!: (code: number) => void;
  const exited = new Promise<number>((r) => (resolveExit = r));
  const files: Record<string, string> = { [OUTPUTS_PATH]: OUTPUTS, ...(s.files ?? {}) };
  const connectFn: ConnectFn = s.connectFn ?? (() => new FakeClient((c) => c.emit("connect")));

  const deps: MainDeps = {
    argv: s.argv ?? ["probe", "--outputs", OUTPUTS_PATH, "--timeout", "30"],
    sinks: {
      out: (l, d) => (stdout.push(l), d?.()),
      err: (l, d) => (stderr.push(l), d?.()),
    },
    stdoutIsTty: false,
    now: () => Date.now(),
    readTextFile: (p) => {
      if (p instanceof URL) return readFileSync(fileURLToPath(p), "utf8");
      if (p in files) return files[p] as string;
      throw new LeakyError("ENOENT");
    },
    readCredentials: s.readCredentials ?? ((region, prefix, name) => readDeviceCredentials(region, prefix, name, s.ssm ?? goodSsm)),
    startConnection: (cfg) => startMqttConnection({ ...cfg, connectFn, reconnectDelayMs: 20, closeBoundMs: 50 }),
    onSignal: (h) => (signal = h),
    setTimer: (fn) => ((timerFn = fn), 1),
    clearTimer: () => {},
    exit: resolveExit,
  };
  const tick = () => new Promise<void>((r) => setTimeout(r, 30));
  void main(deps);
  if (s.drive) await s.drive({ fireSignal: () => signal(), fireTimer: () => timerFn(), tick });
  const code = await Promise.race([
    exited,
    new Promise<number>((_, rej) => setTimeout(() => rej(new Error("run did not exit")), 3000)),
  ]);
  return { stdout, stderr, code };
}

function expectNoSecret(text: string): void {
  for (const m of SECRET_MARKERS) expect(text).not.toContain(m);
}

function expectClean(r: Result): void {
  expectNoSecret([...r.stdout, ...r.stderr].join("\n"));
}

describe("fake-device secret leaks (3.7, 10.2, 10.5)", () => {
  it("parameter read fails with a message that echoes the secrets: line has path and code only", async () => {
    const ssm: SsmLike = {
      async send() {
        throw new LeakyError("AccessDeniedException");
      },
    };
    const r = await run({ ssm });
    expect(r.code).toBe(1);
    expect(r.stdout).toEqual([]);
    expect(r.stderr).toHaveLength(1);
    expect(r.stderr[0]).toContain("/sirenus/dev/beacon/sim-1/cert");
    expect(r.stderr[0]).toContain("AccessDeniedException");
    expectClean(r);
  });

  it("key read fails after the cert read succeeded: no part of the cert value is printed", async () => {
    const ssm: SsmLike = {
      async send(cmd) {
        const name = (cmd as unknown as { input: { Name: string } }).input.Name;
        if (name.endsWith("/key")) throw new LeakyError("KMSInvalidStateException");
        return { Parameter: { Value: CERT } };
      },
    };
    const r = await run({ ssm });
    expect(r.code).toBe(1);
    expect(r.stderr[0]).toContain("/sirenus/dev/beacon/sim-1/key");
    expectClean(r);
  });

  it("parameter read fails with an error whose name is PEM text: falls back to a fixed code", async () => {
    const ssm: SsmLike = {
      async send() {
        const e = new Error(LEAKY_MESSAGE);
        e.name = KEY;
        throw e;
      },
    };
    const r = await run({ ssm });
    expect(r.code).toBe(1);
    expect(r.stderr[0]).toContain("UnknownError");
    expectClean(r);
  });

  it("an unusable key value reports the path only", async () => {
    const ssm: SsmLike = {
      async send(cmd) {
        const name = (cmd as unknown as { input: { Name: string } }).input.Name;
        return { Parameter: { Value: name.endsWith("/cert") ? CERT : "   " } };
      },
    };
    const r = await run({ ssm });
    expect(r.code).toBe(1);
    expect(r.stderr[0]).toContain("/sirenus/dev/beacon/sim-1/key");
    expectClean(r);
  });

  it("an unexpected throw during startup prints a code, not the message", async () => {
    const r = await run({
      readCredentials: async () => {
        throw new LeakyError("TypeError");
      },
    });
    expect(r.code).toBe(1);
    expect(r.stderr).toHaveLength(1);
    expectClean(r);
  });

  it("an outputs file that is not JSON and holds secret text does not echo it", async () => {
    const r = await run({ files: { [OUTPUTS_PATH]: `{ ${CERT} ${KEY}` } });
    expect(r.code).toBe(1);
    expect(r.stderr[0]).toContain(OUTPUTS_PATH);
    expectClean(r);
  });

  it("an outputs file with secrets in a wrong-typed value does not echo it", async () => {
    const bad = JSON.stringify({ ...JSON.parse(OUTPUTS), region: { leak: CERT }, iot_endpoint: KEY });
    const r = await run({ files: { [OUTPUTS_PATH]: bad } });
    expect(r.code).toBe(1);
    expectClean(r);
  });

  it("bad arguments are reported without secrets", async () => {
    const r = await run({ argv: ["bogus"] });
    expect(r.code).toBe(1);
    expectClean(r);
  });

  it("connect error whose message echoes the secrets writes the code only, in every mode", async () => {
    for (const mode of ["show", "probe", "retained"]) {
      const connectFn: ConnectFn = () =>
        new FakeClient((c) => c.emit("error", new LeakyError("ERR_SSL_TLSV1_ALERT_UNKNOWN_CA")));
      const r = await run({
        argv: [mode, "--outputs", OUTPUTS_PATH, "--timeout", "30"],
        connectFn,
        async drive(h) {
          await h.tick();
          h.fireSignal();
        },
      });
      expect(r.code, mode).toBe(mode === "retained" ? 1 : 0);
      expect(r.stderr.join("\n")).toContain("ERR_SSL_TLSV1_ALERT_UNKNOWN_CA");
      expectClean(r);
    }
  });

  it("a connect function that throws a leaky error is reported by code only", async () => {
    const connectFn: ConnectFn = () => {
      throw new LeakyError("ERR_OSSL_PEM_NO_START_LINE");
    };
    const r = await run({
      connectFn,
      async drive(h) {
        await h.tick();
        h.fireSignal();
      },
    });
    expect(r.stderr.join("\n")).toContain("ERR_OSSL_PEM_NO_START_LINE");
    expectClean(r);
  });

  it("a rejected subscription with a leaky error writes the topic only", async () => {
    const connectFn: ConnectFn = () => {
      const c = new FakeClient((x) => x.emit("connect"));
      c.subscribeCb = (cb) => cb(new LeakyError("SubscribeError"));
      return c;
    };
    const r = await run({
      connectFn,
      async drive(h) {
        await h.tick();
        h.fireSignal();
      },
    });
    expect(r.stderr.join("\n")).toContain("rejected");
    expect(r.stdout).toEqual([]);
    expectClean(r);
  });

  it("the timeout lines never carry secrets (never ready, no retained message)", async () => {
    const neverReady = await run({
      connectFn: () => new FakeClient(() => {}),
      async drive(h) {
        await h.tick();
        h.fireTimer();
      },
    });
    expect(neverReady.code).toBe(1);
    expectClean(neverReady);

    const noRetained = await run({
      argv: ["retained", "--outputs", OUTPUTS_PATH, "--timeout", "30"],
      async drive(h) {
        await h.tick();
        h.fireTimer();
      },
    });
    expect(noRetained.code).toBe(1);
    expect(noRetained.stdout).toEqual([]);
    expectClean(noRetained);
  });

  it("a payload that echoes secret text is reported as invalid without the text, in every mode", async () => {
    for (const mode of ["show", "probe", "retained"]) {
      const connectFn: ConnectFn = () =>
        new FakeClient((c) => {
          c.emit("connect");
          queueMicrotask(() => c.emit("message", "t", new TextEncoder().encode(`${CERT} ${KEY}`), { retain: true }));
        });
      const r = await run({
        argv: [mode, "--outputs", OUTPUTS_PATH, "--timeout", "30"],
        connectFn,
        async drive(h) {
          await h.tick();
          h.fireSignal();
        },
      });
      expect(r.stdout.length, mode).toBeGreaterThan(0);
      expectClean(r);
    }
  });

  it("normal output after a connect holds no secrets and the client never publishes", async () => {
    let client!: FakeClient;
    const connectFn: ConnectFn = () => {
      client = new FakeClient((c) => {
        c.emit("connect");
        queueMicrotask(() => c.emit("message", "t", new TextEncoder().encode(VALID_PAYLOAD), { retain: true }));
      });
      return client;
    };
    const r = await run({
      connectFn,
      async drive(h) {
        await h.tick();
        h.fireSignal();
      },
    });
    expect(r.stdout.length).toBeGreaterThanOrEqual(2);
    expectClean(r);
    expect(client.published).toBe(0);
  });

  it("an offline event after Ready holds no secrets", async () => {
    const connectFn: ConnectFn = () =>
      new FakeClient((c) => {
        c.emit("connect");
        setTimeout(() => c.emit("close"), 5);
      });
    const r = await run({
      connectFn,
      async drive(h) {
        await h.tick();
        h.fireSignal();
      },
    });
    expect(r.stdout.join("\n")).toContain("offline");
    expectClean(r);
  });

  it("secrets reach the MQTT client options only, and are not in the environment", async () => {
    const seen: unknown[] = [];
    const connectFn: ConnectFn = (o) => {
      seen.push(o);
      return new FakeClient((c) => c.emit("connect"));
    };
    const r = await run({
      connectFn,
      async drive(h) {
        await h.tick();
        h.fireSignal();
      },
    });
    expect((seen[0] as { cert: string; key: string }).cert).toBe(CERT);
    expect((seen[0] as { cert: string; key: string }).key).toBe(KEY);
    expectClean(r);
    expectNoSecret(JSON.stringify(process.env));
  });

  it("no file written during these runs contains the secrets (3.7, 10.5)", () => {
    const roots = [tmpdir(), fileURLToPath(new URL("../..", import.meta.url))];
    const hits: string[] = [];
    const walk = (dir: string, depth: number): void => {
      if (depth > 3) return;
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        return;
      }
      for (const name of names) {
        if (name === "node_modules" || name === ".git") continue;
        const p = join(dir, name);
        let st;
        try {
          st = statSync(p);
        } catch {
          continue;
        }
        if (st.isDirectory()) walk(p, depth + 1);
        else if (st.isFile() && st.mtimeMs >= START && st.size < 1_000_000 && !p.endsWith("secrets.test.ts")) {
          try {
            const text = readFileSync(p, "utf8");
            // Skip the bundler's cached copy of this very test file, which holds the literals.
            if (text.includes("SECRET_MARKERS")) continue;
            // Only the unique secret bodies: generic PEM headers also appear in other cached test sources.
            if ([CERT_BODY, KEY_BODY].some((m) => text.includes(m))) hits.push(p);
          } catch {
            // unreadable file: skip
          }
        }
      }
    };
    for (const r of roots) walk(r, 0);
    expect(hits).toEqual([]);
  });
});
