import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { openIncident, type ExecutionStarter, type OpenDeps, type StartExecutionParams } from "../../engine/open.js";
import { dedupLockKey, eventGuardKey, incidentKey, timelineEventKey } from "../../engine/table.js";

const ENV = { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" };
const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const NOW = new Date("2026-01-01T00:00:10.000Z");

function openEvent(over: Partial<OpenIncidentEvent> = {}): OpenIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: "evt-1",
    action: "open",
    level: 2,
    dedupKey: "key-1",
    source: { kind: "manual", ref: "ref-1" },
    summary: "Checkout errors are high.",
    occurredAt: "2026-01-01T00:00:00Z",
    ...over,
  };
}

/** Fake Step Functions: one execution per name, like a Standard state machine. */
class FakeSfn implements ExecutionStarter {
  readonly calls: StartExecutionParams[] = [];
  readonly executions = new Set<string>();
  failNext = 0;
  async startExecution(params: StartExecutionParams): Promise<unknown> {
    this.calls.push(params);
    if (this.failNext > 0) {
      this.failNext -= 1;
      throw new Error("ThrottlingException");
    }
    if (this.executions.has(params.name)) {
      const err = new Error("exists");
      err.name = "ExecutionAlreadyExists";
      throw err;
    }
    this.executions.add(params.name);
    return {};
  }
}

let table: MemoryTable;
let sfn: FakeSfn;
let deps: OpenDeps;
let capture: ConsoleCapture;
let counter: number;

beforeEach(() => {
  table = new MemoryTable();
  sfn = new FakeSfn();
  counter = 0;
  deps = {
    store: asyncStore(table),
    starter: sfn,
    stateMachineArn: ARN,
    env: ENV,
    now: () => NOW,
    newIncidentId: () => `inc-${++counter}`,
  };
  capture = captureConsole();
});
afterEach(() => capture.restore());

const incidents = () => table.scan().filter((i) => i.sk === "INCIDENT");

describe("openIncident", () => {
  it("creates the incident, the opened event, guards and starts one execution with both waits", async () => {
    await expect(openIncident(deps, openEvent())).resolves.toBe("created");
    expect(table.get(incidentKey("inc-1"))).toMatchObject({
      status: "open",
      level: 2,
      tierStage: "tier1",
      seqCounter: 1,
      started: true,
      eventId: "evt-1",
      dedupKey: "key-1",
      occurredAt: "2026-01-01T00:00:00Z",
      summary: "Checkout errors are high.",
    });
    expect(table.get(timelineEventKey("inc-1", 1))).toMatchObject({
      type: "opened",
      seq: 1,
      sourceOccurredAt: "2026-01-01T00:00:00Z",
    });
    expect(table.get(eventGuardKey("evt-1"))).toMatchObject({ incidentId: "inc-1" });
    expect(table.get(dedupLockKey("key-1"))).toMatchObject({
      openIncidentId: "inc-1",
      openOccurredAtMs: Date.parse("2026-01-01T00:00:00Z"),
    });
    expect(sfn.calls).toHaveLength(1);
    expect(sfn.calls[0]).toMatchObject({ stateMachineArn: ARN, name: "inc-1" });
    expect(JSON.parse(sfn.calls[0]!.input)).toEqual({
      incidentId: "inc-1",
      tier1WaitSeconds: 30,
      tier2WaitSeconds: 45,
    });
    expect(capture.byMsg("incident_opened")).toHaveLength(1);
    expect(capture.byMsg("incident_execution_started")).toHaveLength(1);
    expect(capture.lines().some((l) => l.raw.includes("Checkout errors"))).toBe(false);
  });

  it("ignores a level 1 open without reading or writing", async () => {
    await expect(openIncident(deps, openEvent({ level: 1 }))).resolves.toBe("level1_ignored");
    expect(table.writes).toBe(0);
    expect(sfn.calls).toHaveLength(0);
    expect(capture.byMsg("incident_level1_ignored")).toHaveLength(1);
  });

  it.each([undefined, "", "0", "-5", "1.5", "abc"])("rejects Tier_Wait %j and stores nothing", async (bad) => {
    const env = { TIER1_WAIT_SECONDS: bad, TIER2_WAIT_SECONDS: "45" };
    await expect(openIncident({ ...deps, env }, openEvent())).rejects.toThrow();
    expect(table.writes).toBe(0);
    expect(sfn.calls).toHaveLength(0);
  });

  it("drops a repeated eventId and a second event on an open key without new writes", async () => {
    await openIncident(deps, openEvent());
    const writes = table.writes;
    await expect(openIncident(deps, openEvent())).resolves.toBe("duplicate");
    await expect(openIncident(deps, openEvent({ eventId: "evt-2", level: 2 }))).resolves.toBe("duplicate");
    expect(table.writes).toBe(writes + 2);
    expect(incidents()).toHaveLength(1);
    expect(sfn.calls).toHaveLength(1);
    expect(table.query("inc-1", "E#")).toHaveLength(1);
  });

  it("keeps the incident when the start fails, and a retry starts it once (2.9, 3.3, 3.4)", async () => {
    sfn.failNext = 1;
    await expect(openIncident(deps, openEvent())).rejects.toThrow("ThrottlingException");
    expect(table.get(incidentKey("inc-1"))).toMatchObject({ status: "open", started: false, seqCounter: 1 });
    expect(table.query("inc-1", "E#")).toHaveLength(1);

    await expect(openIncident(deps, openEvent())).resolves.toBe("recovered");
    expect(incidents()).toHaveLength(1);
    expect(sfn.executions.size).toBe(1);
    expect(table.get(incidentKey("inc-1"))?.["started"]).toBe(true);
  });

  it("recovers when the create committed but the response was lost", async () => {
    table.failWriteAt(1, "after");
    await expect(openIncident(deps, openEvent())).rejects.toThrow();
    await expect(openIncident(deps, openEvent())).resolves.toBe("recovered");
    expect(incidents()).toHaveLength(1);
    expect(sfn.executions.size).toBe(1);
  });

  it("treats ExecutionAlreadyExists as success and marks started", async () => {
    sfn.executions.add("inc-1");
    await expect(openIncident(deps, openEvent())).resolves.toBe("created");
    expect(table.get(incidentKey("inc-1"))?.["started"]).toBe(true);
  });

  it("fails accept when the create write fails, leaving nothing started", async () => {
    table.failWriteAt(1, "before");
    await expect(openIncident(deps, openEvent())).rejects.toThrow();
    expect(table.scan()).toHaveLength(0);
    expect(sfn.calls).toHaveLength(0);
    expect(capture.byMsg("engine_step_failed").length).toBeGreaterThan(0);
  });

  it("creates exactly one incident and one execution for two concurrent opens", async () => {
    const results = await Promise.all([
      openIncident(deps, openEvent({ eventId: "evt-a" })),
      openIncident(deps, openEvent({ eventId: "evt-b" })),
    ]);
    expect(results).toHaveLength(2);
    expect(incidents()).toHaveLength(1);
    expect(sfn.executions.size).toBe(1);
  });

  it("ignores an open older than the last resolve", async () => {
    table.put({ ...dedupLockKey("key-1"), lastResolveMs: Date.parse("2026-01-01T00:05:00Z") });
    await expect(openIncident(deps, openEvent())).resolves.toBe("late_ignored");
    expect(incidents()).toHaveLength(0);
    expect(sfn.calls).toHaveLength(0);
    expect(capture.byMsg("incident_late_open_ignored")).toHaveLength(1);
  });

  it("opens a new incident when the latest one is closed and the open is not older than the resolve", async () => {
    const resolveMs = Date.parse("2026-01-01T00:05:00Z");
    table.put({ ...dedupLockKey("key-1"), latestIncidentId: "old", lastResolveMs: resolveMs });
    const ev = openEvent({ eventId: "evt-new", occurredAt: "2026-01-01T00:05:00Z" });
    await expect(openIncident(deps, ev)).resolves.toBe("created");
    expect(table.get(dedupLockKey("key-1"))).toMatchObject({
      openIncidentId: "inc-1",
      lastResolveMs: resolveMs,
    });
  });

  it("never restarts a closed incident on a repeated eventId", async () => {
    await openIncident(deps, openEvent());
    table.update({ key: incidentKey("inc-1"), set: { status: "closed" } });
    table.update({ key: dedupLockKey("key-1"), remove: ["openIncidentId"] });
    const calls = sfn.calls.length;
    await expect(openIncident(deps, openEvent())).resolves.toBe("duplicate");
    expect(sfn.calls).toHaveLength(calls);
  });
});
