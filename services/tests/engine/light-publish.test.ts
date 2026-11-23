// Example tests for the light publisher (beacon-firmware 1.6, 1.7, 1.9, 2.1, 2.2, 2.5, 2.7, 2.8, 2.9, 2.10).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenIncidentEvent, ResolveIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { CALL_DEADLINE_MS, publishCurrentState } from "../../engine/light-publish";
import { openIncident, type ExecutionStarter, type StartExecutionParams } from "../../engine/open.js";
import { resolveIncident, type ExecutionStopper } from "../../engine/resolve.js";
import { incidentKey } from "../../engine/table";
import { createNotifyLightHandler } from "../../notify-light/handler";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { readValidExamples } from "../support/contract-examples";
import { createFakeClock, type FakeClock } from "../support/fake-clock";
import { createFakeIot, createFakeLightReader, type FakeIot, type FakeLightReader } from "../support/fake-iot";
import { MemoryTable } from "../support/memory-table";

const ID = "inc-1";
const TOPIC = "test/beacon/signal";
const ENDPOINT = "iot.test.invalid";
const ENV = { IOT_DATA_ENDPOINT: ENDPOINT, SIGNAL_TOPIC: TOPIC };

let clock: FakeClock;
let table: MemoryTable;
let iot: FakeIot;
let reader: FakeLightReader;
let capture: ConsoleCapture;

beforeEach(() => {
  clock = createFakeClock(1_700_000_000_000);
  table = new MemoryTable();
  iot = createFakeIot({ clock });
  reader = createFakeLightReader(table, { clock });
  capture = captureConsole();
});
afterEach(() => capture.restore());

const putIncident = (item: Record<string, unknown>): void => table.put({ ...incidentKey(ID), ...item });
const run = (env: Record<string, string | undefined> = ENV): Promise<void> =>
  publishCurrentState(ID, { env, reader, port: iot, now: clock.now });
const msgs = (): unknown[] => capture.lines().map((l) => l.parsed?.["msg"]);

describe("publishCurrentState examples", () => {
  it("ends at level 0 when a late level 3 call meets a close (1.9)", async () => {
    putIncident({ status: "open", lightLevel: 3, seqCounter: 5 });
    // The close commits after the call read level 3 and before its publish lands.
    iot.setBeforePublishHook((index) => {
      if (index === 1) putIncident({ status: "closed", lightLevel: 0, seqCounter: 7 });
    });
    await run();
    expect(iot.published.map((p) => (p.json as { level: number }).level)).toEqual([3, 0]);
    expect(iot.retainedJson(TOPIC)).toMatchObject({ incidentId: ID, level: 0, seq: 7 });
  });

  it("retries a failed close publish once (2.10)", async () => {
    putIncident({ status: "closed", lightLevel: 0, seqCounter: 4 });
    iot.next({ fail: new Error("boom") });
    await run();
    expect(iot.published).toHaveLength(2);
    expect(iot.retainedJson(TOPIC)).toMatchObject({ incidentId: ID, level: 0 });
    expect(msgs()).toEqual(["light_published"]);
  });

  it("logs one failure after the single retry also fails (2.1, 2.10)", async () => {
    putIncident({ status: "closed", lightLevel: 0, seqCounter: 4 });
    iot.failAll(new Error("boom"));
    await run();
    expect(iot.published).toHaveLength(2);
    expect(msgs()).toEqual(["light_publish_failed"]);
    expect(capture.lines()[0]?.parsed).toMatchObject({ incidentId: ID, lightLevel: 0 });
  });

  it("stops at the 2 s deadline with one log line and no further publish (2.9)", async () => {
    putIncident({ status: "open", lightLevel: 2, seqCounter: 2 });
    iot.delayAll(5000); // every request runs into its timeout
    const startedAt = clock.now();
    await expect(run()).resolves.toBeUndefined();
    expect(clock.now() - startedAt).toBeLessThanOrEqual(CALL_DEADLINE_MS);
    expect(iot.published).toHaveLength(2);
    expect(msgs()).toEqual(["light_publish_failed"]);
  });

  it("logs a deadline skip when the time is gone before the first publish (2.9)", async () => {
    putIncident({ status: "open", lightLevel: 2, seqCounter: 2 });
    reader.setBeforeReadHook(() => clock.advance(CALL_DEADLINE_MS));
    await run();
    expect(iot.published).toHaveLength(0);
    expect(capture.lines()).toHaveLength(1);
    expect(capture.lines()[0]?.parsed).toMatchObject({ msg: "light_publish_skipped", reason: "deadline" });
  });

  it("keeps the earlier publish when the re-read fails (2.2)", async () => {
    putIncident({ status: "open", lightLevel: 2, seqCounter: 2 });
    reader.next({}, { fail: new Error("read boom") });
    await run();
    expect(iot.published).toHaveLength(1);
    expect(iot.retainedJson(TOPIC)).toMatchObject({ incidentId: ID, level: 2, seq: 2 });
    expect(msgs()).toEqual(["light_published", "light_read_failed"]);
  });

  it("skips with one line for a missing incident and for an open incident without a light level (1.6, 1.7)", async () => {
    await run();
    putIncident({ status: "open", seqCounter: 1 });
    await run();
    expect(iot.published).toHaveLength(0);
    expect(capture.lines().map((l) => l.parsed)).toMatchObject([
      { msg: "light_publish_skipped", reason: "incident_not_found" },
      { msg: "light_publish_skipped", reason: "no_light_level" },
    ]);
  });

  it.each([
    ["IOT_DATA_ENDPOINT", { SIGNAL_TOPIC: TOPIC }],
    ["SIGNAL_TOPIC", { IOT_DATA_ENDPOINT: ENDPOINT }],
  ])("names only the variable when %s is missing (2.7)", async (name, env) => {
    putIncident({ status: "open", lightLevel: 2, seqCounter: 2 });
    await run(env);
    expect(iot.published).toHaveLength(0);
    expect(capture.lines()).toHaveLength(1);
    const line = capture.lines()[0];
    expect(line?.parsed).toMatchObject({ msg: "light_config_missing", variable: name });
    expect(line?.raw).not.toContain(ENDPOINT);
    expect(line?.raw).not.toContain(TOPIC);
  });
});

describe("core with no device registered", () => {
  const examples = new Map(readValidExamples().map((e) => [e.name, e.value]));
  const CW_OPEN = examples.get("cloudwatch-open.json") as OpenIncidentEvent;
  const CW_RESOLVE = examples.get("cloudwatch-resolve.json") as ResolveIncidentEvent;
  const saved = { endpoint: process.env["IOT_DATA_ENDPOINT"], topic: process.env["SIGNAL_TOPIC"] };

  beforeEach(() => {
    delete process.env["IOT_DATA_ENDPOINT"];
    delete process.env["SIGNAL_TOPIC"];
  });
  afterEach(() => {
    if (saved.endpoint !== undefined) process.env["IOT_DATA_ENDPOINT"] = saved.endpoint;
    if (saved.topic !== undefined) process.env["SIGNAL_TOPIC"] = saved.topic;
  });

  it("opens, escalates and closes without error and keeps light_set_stub (2.5, 2.8)", async () => {
    const starts: StartExecutionParams[] = [];
    const sfn: ExecutionStarter & ExecutionStopper = {
      startExecution: async (p) => {
        starts.push(p);
        return {};
      },
      stopExecution: async () => {},
    };
    const now = () => new Date("2026-11-03T09:00:00.000Z");
    const store = asyncStore(table);

    await expect(
      openIncident(
        {
          store,
          starter: sfn,
          stateMachineArn: "arn:aws:states:us-east-1:000000000000:stateMachine:test",
          env: { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" },
          now,
          newIncidentId: () => ID,
        },
        CW_OPEN,
      ),
    ).resolves.toBe("created");

    // Real light effect, so the publisher runs and finds no IoT configuration.
    const notify = createNotifyLightHandler(() => ({ store, timeline: { now, sleep: async () => {} } }));
    await expect(notify({ incidentId: ID, level: 2 })).resolves.toEqual({ result: "written" });
    await expect(notify({ incidentId: ID, level: 3 })).resolves.toEqual({ result: "written" });

    await expect(
      resolveIncident(
        {
          store,
          executions: sfn,
          stateMachineArn: "arn:aws:states:us-east-1:000000000000:stateMachine:test",
          now,
          sleep: async () => {},
        },
        CW_RESOLVE,
      ),
    ).resolves.toEqual({ outcome: "closed", incidentId: ID });

    expect(starts).toHaveLength(1);
    expect(table.get(incidentKey(ID))).toMatchObject({ status: "closed", lightLevel: 0 });
    expect(capture.byMsg("light_set_stub")).toHaveLength(2);
    expect(capture.byMsg("light_config_missing")).toHaveLength(3);
    expect(capture.byMsg("engine_step_failed")).toHaveLength(0);
  });
});
