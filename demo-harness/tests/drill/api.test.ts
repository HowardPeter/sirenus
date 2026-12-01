import { afterEach, describe, expect, it, vi } from "vitest";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import type { AlarmState } from "../../src/drill/alarms.js";
import { newRunRecord, type Channel, type Phase } from "../../src/drill/run.js";
import { getLiveLock, getRun, putRun, releaseLock, type StoreCtx } from "../../src/drill/store.js";
import { createApi, handler } from "../../src/drill-api.js";
import { createFakeTable, key } from "./fake-table.js";

const T0 = new Date("2026-11-20T10:00:00Z");
const ALARMS = {
  errors: { name: "page-errors", arn: "arn:fake:alarm:errors" },
  latency: { name: "page-latency", arn: "arn:fake:alarm:latency" },
};

function setup(opts: { limit?: number; startFails?: boolean } = {}) {
  const table = createFakeTable();
  const store: StoreCtx = { client: table, table: "drill" };
  const s = {
    page: { errors: "OK", latency: "OK" } as Record<string, AlarmState>,
    started: [] as string[],
    startFails: opts.startFails ?? false,
    n: 0,
  };
  const api = createApi({
    store,
    pageAlarms: async () => s.page,
    startExecution: async (name) => {
      if (s.startFails) throw new Error("sfn down");
      s.started.push(name);
    },
    alarms: ALARMS,
    dailyLimit: opts.limit ?? 20,
    now: () => T0,
    newRunId: () => `run-${++s.n}`,
  });
  return { table, store, s, api };
}

function ev(method: string, path: string, body?: unknown): APIGatewayProxyEventV2 {
  return {
    rawPath: path,
    routeKey: `${method} ${path}`,
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: { http: { method } },
  } as unknown as APIGatewayProxyEventV2;
}

const start = (id: unknown, path = "/v0/web/drills") => ev("POST", path, { scenarioId: id });
const parse = (r: unknown) => JSON.parse((r as { body: string }).body);
const status = (r: unknown) => (r as { statusCode: number }).statusCode;

describe("start", () => {
  it("creates a warming run, locks, starts the machine and returns 202", async () => {
    const { api, store, s } = setup();
    const r = await api.handle(start("the-regex"));
    expect(status(r)).toBe(202);
    expect(parse(r)).toMatchObject({ runId: "run-1", scenarioId: "the-regex", phase: "warming", pageAlarmArn: ALARMS.errors.arn });
    expect(s.started).toEqual(["run-1"]);
    expect((await getLiveLock(store, T0))?.runId).toBe("run-1");
    expect((await getRun(store, "run-1"))?.channel).toBe("web");
  });

  it("records channel script on the IAM route family", async () => {
    const { api, store } = setup();
    expect(status(await api.handle(start("the-regex", "/v0/drills")))).toBe(202);
    expect((await getRun(store, "run-1"))?.channel).toBe("script" satisfies Channel);
  });

  it("works for a user in the demo group: claims are never read", async () => {
    const { api } = setup();
    const e = { ...start("the-regex"), requestContext: { http: { method: "POST" }, authorizer: { jwt: { claims: { "cognito:groups": "demo" } } } } };
    expect(status(await api.handle(e as unknown as APIGatewayProxyEventV2))).toBe(202);
  });

  it("refuses an unknown scenario with 400 and writes nothing", async () => {
    const { api, table } = setup();
    const r = await api.handle(start("nope"));
    expect(status(r)).toBe(400);
    expect(parse(r).code).toBe("unknown_scenario");
    expect(table.items.size).toBe(0);
  });

  it("refuses with alarm_active and writes nothing", async () => {
    const { api, table, s } = setup();
    s.page = { errors: "OK", latency: "ALARM" };
    const r = await api.handle(start("the-regex"));
    expect(status(r)).toBe(409);
    expect(parse(r)).toMatchObject({ code: "alarm_active", message: "A page alarm is already firing." });
    expect(table.items.size).toBe(0);
  });

  it("stores the page alarm ARN of the scenario's own alarm", async () => {
    const { api, store } = setup();
    await api.handle(start("the-regex"));
    expect((await getRun(store, "run-1"))?.pageAlarmArn).toBe(ALARMS.errors.arn);
    await releaseLock(store, "run-1");
    const r = await api.handle(start("the-slow-morning"));
    expect(parse(r).pageAlarmArn).toBe(ALARMS.latency.arn);
  });

  it("refuses with busy while a lock is live, and spends no daily slot", async () => {
    const { api, table } = setup({ limit: 2 });
    expect(status(await api.handle(start("the-regex")))).toBe(202);
    const r = await api.handle(start("the-regex"));
    expect(status(r)).toBe(409);
    expect(parse(r).code).toBe("busy");
    expect(table.items.get(key("DAY#2026-11-20", "COUNT"))?.count).toBe(1);
    expect([...table.items.values()].filter((i) => i.pk === "RUN")).toHaveLength(1);
  });

  it("refuses with daily_limit, frees the lock and creates no run", async () => {
    const { api, table, store } = setup({ limit: 0 });
    const r = await api.handle(start("the-regex"));
    expect(status(r)).toBe(429);
    expect(parse(r).code).toBe("daily_limit");
    expect(await getLiveLock(store, T0)).toBeNull();
    expect([...table.items.values()].some((i) => i.pk === "RUN")).toBe(false);
  });

  it("accepts at most one of simultaneous starts", async () => {
    const { api, s } = setup();
    const results = await Promise.all([1, 2, 3, 4].map(() => api.handle(start("the-regex"))));
    expect(results.map(status).filter((c) => c === 202)).toHaveLength(1);
    expect(results.map(status).filter((c) => c === 409)).toHaveLength(3);
    expect(s.started).toHaveLength(1);
  });

  it("marks the run failed, frees the lock and returns 5xx when the machine cannot start", async () => {
    const { api, store } = setup({ startFails: true });
    const r = await api.handle(start("the-regex"));
    expect(status(r)).toBe(500);
    expect(parse(r).code).toBe("internal");
    const run = await getRun(store, "run-1");
    expect(run).toMatchObject({ phase: "done", endReason: "failed" });
    expect(await getLiveLock(store, T0)).toBeNull();
  });

  it("takes over an expired lock", async () => {
    const { api, table } = setup();
    table.items.set(key("LOCK", "ACTIVE"), { pk: "LOCK", sk: "ACTIVE", runId: "old", expiresAt: 1 });
    expect(status(await api.handle(start("the-regex")))).toBe(202);
  });
});

describe("end fault", () => {
  async function runIn(phase: Phase) {
    const t = setup();
    await putRun(
      t.store,
      { ...newRunRecord({ runId: "r1", scenarioId: "the-regex", channel: "web", pageAlarmArn: "a", maxDurationSeconds: 600, now: T0 }), phase },
    );
    return t;
  }

  it.each(["warming", "injecting"] as const)("accepts in %s and exposes endRequested", async (phase) => {
    const { api } = await runIn(phase);
    const r = await api.handle(ev("POST", "/v0/web/drills/r1/end"));
    expect(status(r)).toBe(200);
    expect(parse(r).endRequested).toBe(T0.toISOString());
  });

  it.each(["recovering", "done"] as const)("changes nothing in %s", async (phase) => {
    const { api, store } = await runIn(phase);
    const r = await api.handle(ev("POST", "/v0/drills/r1/end"));
    expect(status(r)).toBe(200);
    expect(parse(r)).toMatchObject({ phase, endRequested: null });
    expect((await getRun(store, "r1"))?.endRequestedAt).toBeUndefined();
  });

  it("returns 404 not_found for an unknown run id", async () => {
    const { api } = setup();
    const r = await api.handle(ev("POST", "/v0/web/drills/missing/end"));
    expect(status(r)).toBe(404);
    expect(parse(r).code).toBe("not_found");
  });

  it("returns 404 for an unknown route", async () => {
    const { api } = setup();
    expect(status(await api.handle(ev("DELETE", "/v0/web/drills")))).toBe(404);
  });
});

describe("read routes", () => {
  const T1 = new Date("2026-11-20T11:00:00Z");
  const seed = async (store: StoreCtx, id: string, phase: Phase = "done") => {
    const run = newRunRecord({ runId: id, scenarioId: "the-regex", channel: "web", pageAlarmArn: "arn:fake:alarm", maxDurationSeconds: 600, now: T1 });
    await putRun(store, { ...run, phase });
  };

  for (const base of ["/v0/web/drills", "/v0/drills"]) {
    it(`${base}: lists scenarios without fault parameters, fixed path before /{runId}`, async () => {
      const { api } = setup();
      const r = await api.handle(ev("GET", `${base}/scenarios`));
      expect(status(r)).toBe(200);
      const [first] = parse(r).scenarios;
      expect(first).toMatchObject({ id: "the-regex", kind: expect.any(String), maxDurationSeconds: expect.any(Number) });
      expect(first.fault).toBeUndefined();
    });

    it(`${base}: lists runs newest first and gets one by id`, async () => {
      const { api, store } = setup();
      await seed(store, "run-a");
      await seed(store, "run-b");
      expect(parse(await api.handle(ev("GET", base))).runs.map((x: { runId: string }) => x.runId)).toEqual(["run-b", "run-a"]);
      const one = await api.handle(ev("GET", `${base}/run-a`));
      expect(status(one)).toBe(200);
      expect(parse(one).runId).toBe("run-a");
    });
  }

  it("clamps limit and never errors on a bad one", async () => {
    const { api, store } = setup();
    await seed(store, "run-a");
    await seed(store, "run-b");
    expect(parse(await api.handle({ ...ev("GET", "/v0/web/drills"), queryStringParameters: { limit: "1" } })).runs).toHaveLength(1);
    const bad = await api.handle({ ...ev("GET", "/v0/web/drills"), queryStringParameters: { limit: "abc" } });
    expect(status(bad)).toBe(200);
    expect(parse(bad).runs).toHaveLength(2);
  });

  it("returns 404 not_found for an unknown run and an unknown method", async () => {
    const { api } = setup();
    const r = await api.handle(ev("GET", "/v0/web/drills/nope"));
    expect(status(r)).toBe(404);
    expect(parse(r).code).toBe("not_found");
    expect(status(await api.handle(ev("DELETE", "/v0/drills")))).toBe(404);
  });
});

describe("intro audio", () => {
  const VOICE = JSON.stringify({ voiceId: "Matthew", engine: "generative" });
  function introApi(opts: { voice?: string | undefined; fail?: boolean } = {}) {
    const calls: { Text?: string; VoiceId?: string; Engine?: string }[] = [];
    const polly = {
      send: async (cmd: { input: { Text?: string; VoiceId?: string; Engine?: string } }) => {
        if (opts.fail) throw new Error("polly down");
        calls.push(cmd.input);
        return { AudioStream: { transformToByteArray: async () => new Uint8Array([1, 2, 3]) } };
      },
    };
    const api = createApi({
      store: { client: createFakeTable(), table: "drill" },
      pageAlarms: async () => ({ errors: "OK", latency: "OK" }),
      startExecution: async () => {},
      alarms: ALARMS,
      dailyLimit: 20,
      voiceConfig: async () => ("voice" in opts ? opts.voice : VOICE),
      polly,
    });
    return { api, calls };
  }

  it("returns base64 audio/mpeg spoken with the configured voice, cached per scenario (8.2, 8.3)", async () => {
    const { api, calls } = introApi();
    for (const path of ["/v0/web/drills/scenarios/the-regex/intro", "/v0/drills/scenarios/the-regex/intro"]) {
      const r = (await api.handle(ev("GET", path))) as { statusCode: number; headers: Record<string, string>; body: string; isBase64Encoded: boolean };
      expect(r.statusCode).toBe(200);
      expect(r.headers["Content-Type"]).toBe("audio/mpeg");
      expect(r.isBase64Encoded).toBe(true);
      expect(r.body).toBe(Buffer.from([1, 2, 3]).toString("base64"));
    }
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ VoiceId: "Matthew", Engine: "generative" });
  });

  it("returns 404 not_found for an unknown scenario (8.4)", async () => {
    const { api, calls } = introApi();
    const r = await api.handle(ev("GET", "/v0/web/drills/scenarios/nope/intro"));
    expect(status(r)).toBe(404);
    expect(parse(r).code).toBe("not_found");
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["missing parameter", { voice: undefined }],
    ["malformed parameter", { voice: "{" }],
    ["Polly error", { fail: true }],
  ])("returns 502 on %s and the other routes still work (8.5)", async (_n, opts) => {
    const { api } = introApi(opts);
    expect(status(await api.handle(ev("GET", "/v0/web/drills/scenarios/the-regex/intro")))).toBe(502);
    expect(status(await api.handle(ev("GET", "/v0/web/drills/scenarios")))).toBe(200);
    expect(status(await api.handle(ev("GET", "/v0/web/drills/some-run")))).toBe(404);
  });
});

describe("config", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("is a config error (500) when a scenario's pageAlarm is not in PAGE_ALARMS", async () => {
    vi.stubEnv("STATE_MACHINE_ARN", "arn:fake:sm");
    vi.stubEnv("PAGE_ALARMS", JSON.stringify({ errors: ALARMS.errors }));
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const r = await handler(ev("GET", "/v0/web/drills/scenarios"));
    expect(status(r)).toBe(500);
    expect(log.mock.calls[0]?.[0]).toContain("drill_api_config_error");
    log.mockRestore();
  });

  it.each(["", "not json", "{}", "[]", '{"errors":{"name":"n"}}'])("rejects PAGE_ALARMS=%j", async (raw) => {
    vi.stubEnv("STATE_MACHINE_ARN", "arn:fake:sm");
    vi.stubEnv("PAGE_ALARMS", raw);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    expect(status(await handler(ev("GET", "/v0/web/drills/scenarios")))).toBe(500);
    log.mockRestore();
  });
});
