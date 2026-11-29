// Handler output compared to tests/golden/*.json (7.3, 7.7, 7.8, 10.3). The web tests read the same files.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import type { AlarmState } from "../../src/drill/alarms.js";
import type { Fault, FaultScenario } from "../../src/drill/faults.js";
import { enterPhase, newRunRecord, withEndReason, type RunRecord } from "../../src/drill/run.js";
import { putRun, type StoreCtx } from "../../src/drill/store.js";
import { createApi } from "../../src/drill-api.js";
import { createWorker } from "../../src/drill-worker.js";
import { createFakeTable } from "./fake-table.js";

const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "golden");
const golden = (name: string) => JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8"));

const ALARM_ARN = "arn:aws:cloudwatch:us-east-1:000000000000:alarm:fake-page-alarm";
const T0 = new Date("2026-11-20T10:00:00Z");
const at = (s: number) => new Date(T0.getTime() + s * 1000);
const scenario: FaultScenario = { id: "the-regex", maxDurationSeconds: 300, fault: { kind: "fis", actions: [] } };

function ev(method: string, path: string, body?: unknown): APIGatewayProxyEventV2 {
  return {
    rawPath: path,
    routeKey: `${method} ${path}`,
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: { http: { method } },
  } as unknown as APIGatewayProxyEventV2;
}
const parse = (r: unknown) => JSON.parse((r as { body: string }).body);
const status = (r: unknown) => (r as { statusCode: number }).statusCode;

function setup(opts: { limit?: number; pageAlarms?: () => Promise<Record<string, AlarmState>> } = {}) {
  const table = createFakeTable();
  const store: StoreCtx = { client: table, table: "drill" };
  const s = { clock: T0, page: "OK" as AlarmState, n: 0 };
  const api = createApi({
    store,
    pageAlarms: opts.pageAlarms ?? (async () => ({ errors: s.page, latency: "OK" })),
    startExecution: async () => {},
    alarms: { errors: { name: "fake-page-alarm", arn: ALARM_ARN }, latency: { name: "fake-latency", arn: `${ALARM_ARN}-latency` } },
    dailyLimit: opts.limit ?? 20,
    now: () => s.clock,
    newRunId: () => (++s.n === 1 ? "run-1" : `run-${s.n}`),
  });
  const fault: Fault = {
    async inject() {
      return { faultStart: s.clock.toISOString(), experimentId: "exp-fake" };
    },
    async remove() {},
    async isOver() {
      return { over: false };
    },
  };
  const worker = createWorker({
    store,
    scenario: (id) => (id === "the-regex" ? scenario : undefined),
    faults: { fis: fault, flag: fault },
    loadgenOn: async () => {},
    loadgenOff: async () => {},
    pageAlarms: async () => ({ errors: s.page, latency: "OK" }),
    safetyAlarm: async () => "OK",
    now: () => s.clock,
  });
  const setClock = (sec: number) => void (s.clock = at(sec));
  return { store, s, api, worker, setClock };
}

const START = ev("POST", "/v0/web/drills", { scenarioId: "the-regex" });
const END = ev("POST", "/v0/web/drills/run-1/end");

describe("golden: run replies", () => {
  it("End fault in warming: warming, end requested, recovering, then done `ended`", async () => {
    const c = setup();
    const started = await c.api.handle(START);
    expect(status(started)).toBe(202);
    expect(parse(started)).toEqual(golden("run-warming"));
    await c.worker.begin("run-1");

    c.setClock(5);
    const ended = await c.api.handle(END);
    expect(status(ended)).toBe(200);
    expect(parse(ended)).toEqual(golden("run-warming-end-requested"));

    c.setClock(10);
    await c.worker.tick("run-1");
    expect(parse(await c.api.handle(ev("GET", "/v0/web/drills/run-1")))).toEqual(golden("run-recovering-end-requested"));

    c.setClock(20);
    await c.worker.tick("run-1");
    expect(parse(await c.api.handle(ev("GET", "/v0/drills/run-1")))).toEqual(golden("run-done-ended-settling"));
    c.setClock(35);
    await c.worker.settle("run-1");
    expect(parse(await c.api.handle(ev("GET", "/v0/drills/run-1")))).toEqual(golden("run-done-ended"));
  });

  it("injecting, End fault in injecting, and done `max_duration`", async () => {
    const c = setup();
    await c.api.handle(START);
    await c.worker.begin("run-1");
    c.setClock(3);
    await c.worker.tick("run-1");
    expect(parse(await c.api.handle(ev("GET", "/v0/web/drills/run-1")))).toEqual(golden("run-injecting"));

    c.setClock(60);
    expect(parse(await c.api.handle(END))).toEqual(golden("run-injecting-end-requested"));

    const d = setup();
    await d.api.handle(START);
    await d.worker.begin("run-1");
    d.setClock(3);
    await d.worker.tick("run-1");
    d.setClock(303);
    await d.worker.tick("run-1");
    d.setClock(313);
    await d.worker.tick("run-1");
    d.setClock(328);
    await d.worker.settle("run-1");
    expect(parse(await d.api.handle(ev("GET", "/v0/web/drills/run-1")))).toEqual(golden("run-done-max-duration"));
  });

  it("done `failed` with failure: access denied at fault start", async () => {
    const c = setup();
    await c.api.handle(START);
    await c.worker.begin("run-1");
    c.setClock(3);
    await c.worker.cleanup("run-1", "FaultStartDenied");
    const reply = parse(await c.api.handle(ev("GET", "/v0/web/drills/run-1")));
    expect(reply).toMatchObject({ phase: "done", endReason: "failed", failure: "fault_start_denied" });
    expect(reply).toEqual(golden("run-done-failed"));
  });

  it("run list is wrapped as { runs }, newest first", async () => {
    const c = setup();
    const base = (runId: string, now: Date) =>
      newRunRecord({ runId, scenarioId: "the-regex", channel: "web", pageAlarmArn: ALARM_ARN, maxDurationSeconds: 300, now });
    const done: RunRecord = withEndReason(
      enterPhase(enterPhase(enterPhase(base("run-a", T0), "injecting", at(3)), "recovering", at(303)), "done", at(313)),
      "max_duration",
    );
    await putRun(c.store, { ...done, faultStartedAt: at(3).toISOString() });
    await putRun(c.store, base("run-b", at(3600)));
    c.setClock(3600);
    expect(parse(await c.api.handle(ev("GET", "/v0/web/drills")))).toEqual(golden("runs-list"));
  });
});

describe("golden: scenarios", () => {
  it("list is wrapped as { scenarios } and carries no fault parameters", async () => {
    const c = setup();
    const r = await c.api.handle(ev("GET", "/v0/web/drills/scenarios"));
    expect(status(r)).toBe(200);
    const want = golden("scenarios-list");
    expect(Object.keys(parse(r))).toEqual(["scenarios"]);
    // Compared by id.
    expect(parse(r).scenarios.map((x: { id: string }) => x.id)).toEqual(["the-regex", "the-slow-morning"]);
    for (const item of want.scenarios) {
      expect(parse(r).scenarios.find((x: { id: string }) => x.id === item.id)).toEqual(item);
    }
  });
});

describe("golden: errors", () => {
  it("unknown_scenario", async () => {
    const r = await setup().api.handle(ev("POST", "/v0/web/drills", { scenarioId: "nope" }));
    expect([status(r), parse(r)]).toEqual([400, golden("error-unknown-scenario")]);
  });

  it("alarm_active", async () => {
    const c = setup();
    c.s.page = "ALARM";
    const r = await c.api.handle(START);
    expect([status(r), parse(r)]).toEqual([409, golden("error-alarm-active")]);
  });

  it("busy", async () => {
    const c = setup();
    await c.api.handle(START);
    const r = await c.api.handle(START);
    expect([status(r), parse(r)]).toEqual([409, golden("error-busy")]);
  });

  it("daily_limit", async () => {
    const r = await setup({ limit: 0 }).api.handle(START);
    expect([status(r), parse(r)]).toEqual([429, golden("error-daily-limit")]);
  });

  it("not_found", async () => {
    const r = await setup().api.handle(ev("GET", "/v0/web/drills/missing"));
    expect([status(r), parse(r)]).toEqual([404, golden("error-not-found")]);
  });

  it("internal carries no AWS message", async () => {
    const c = setup({
      pageAlarms: async () => {
        throw new Error("AccessDenied");
      },
    });
    const r = await c.api.handle(START);
    expect([status(r), parse(r)]).toEqual([500, golden("error-internal")]);
  });
});
