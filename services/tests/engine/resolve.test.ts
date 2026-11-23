import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ResolveIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { executionArnFor, resolveIncident, type ExecutionStopper, type ResolveDeps } from "../../engine/resolve.js";
import { dedupLockKey, incidentKey } from "../../engine/table.js";
import { writeTimelineEvent } from "../../engine/timeline.js";

const ID = "inc-1";
const KEY = "alarm-a";
const SM_ARN = "arn:aws:states:us-east-1:111111111111:stateMachine:sirenus-dev-escalation";
const OPENED_MS = Date.parse("2026-01-01T00:00:00Z");
const fixedNow = () => new Date("2026-01-01T00:10:00.000Z");

let table: MemoryTable;
let stops: string[];
let lights: unknown[];
let stopError: Error | undefined;
let capture: ConsoleCapture;

const executions: ExecutionStopper = {
  async stopExecution(arn) {
    stops.push(arn);
    if (stopError) throw stopError;
  },
};

function deps(): ResolveDeps {
  return {
    store: asyncStore(table),
    executions,
    stateMachineArn: SM_ARN,
    now: fixedNow,
    sleep: async () => {},
    applyLight: async (input) => {
      lights.push(input);
    },
  };
}

function resolveEvent(occurredAt: string, eventId = "r-1"): ResolveIncidentEvent {
  return {
    schemaVersion: "0",
    eventId,
    action: "resolve",
    dedupKey: KEY,
    source: { kind: "manual", ref: "x" },
    summary: "ok",
    occurredAt,
  };
}

function seedOpen(counter = 3): void {
  table.put({
    ...incidentKey(ID),
    status: "open",
    level: 3,
    tierStage: "tier2",
    seqCounter: counter,
    started: true,
    waitToken: "tok",
    dedupKey: KEY,
  });
  table.put({
    ...dedupLockKey(KEY),
    openIncidentId: ID,
    openOccurredAtMs: OPENED_MS,
    latestIncidentId: ID,
  });
}

beforeEach(() => {
  table = new MemoryTable();
  stops = [];
  lights = [];
  stopError = undefined;
  capture = captureConsole();
});
afterEach(() => capture.restore());

describe("executionArnFor", () => {
  it("derives the execution ARN from the state machine ARN and incident id", () => {
    expect(executionArnFor(SM_ARN, ID)).toBe(
      "arn:aws:states:us-east-1:111111111111:execution:sirenus-dev-escalation:inc-1",
    );
  });
});

describe("resolveIncident", () => {
  it("closes in one transaction: light_set 0 then closed, counter +2, lock freed", async () => {
    seedOpen(3);
    const result = await resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"));
    expect(result).toEqual({ outcome: "closed", incidentId: ID });

    const events = table.query(ID, "E#");
    expect(events.map((e) => [e["seq"], e["type"]])).toEqual([
      [4, "light_set"],
      [5, "closed"],
    ]);
    expect(events[0]?.["lightLevel"]).toBe(0);
    expect(events[1]?.["sourceOccurredAt"]).toBe("2026-01-01T00:05:00Z");
    const incident = table.get(incidentKey(ID));
    expect(incident).toMatchObject({ status: "closed", level: 0, seqCounter: 5 });
    expect(incident?.["waitToken"]).toBeUndefined();
    const lock = table.get(dedupLockKey(KEY));
    expect(lock?.["openIncidentId"]).toBeUndefined();
    expect(lock?.["openOccurredAtMs"]).toBeUndefined();
    expect(lock?.["lastResolveMs"]).toBe(Date.parse("2026-01-01T00:05:00Z"));
    expect(lights).toEqual([{ incidentId: ID, lightLevel: 0 }]);
    expect(stops).toEqual([executionArnFor(SM_ARN, ID)]);
    expect(capture.byMsg("incident_closed")).toHaveLength(1);
  });

  it("stores lightLevel 0 with the close, whatever it was before", async () => {
    seedOpen(3);
    table.put({ ...table.get(incidentKey(ID))!, lightLevel: 3 });
    await resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"));
    expect(table.get(incidentKey(ID))).toMatchObject({ status: "closed", level: 0, lightLevel: 0 });
  });

  it("stores lightLevel 0 on an incident that never had a light_set", async () => {
    seedOpen(3);
    expect(table.get(incidentKey(ID))).not.toHaveProperty("lightLevel");
    await resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"));
    expect(table.get(incidentKey(ID))?.["lightLevel"]).toBe(0);
  });

  it("leaves lightLevel and level untouched when the resolve is stale", async () => {
    seedOpen();
    table.put({ ...table.get(incidentKey(ID))!, lightLevel: 3 });
    await resolveIncident(deps(), resolveEvent("2025-12-31T23:00:00Z"));
    expect(table.get(incidentKey(ID))).toMatchObject({ level: 3, lightLevel: 3 });
  });

  it("leaves the incident open when the resolve is older than the open (still records the time)", async () => {
    seedOpen();
    const result = await resolveIncident(deps(), resolveEvent("2025-12-31T23:00:00Z"));
    expect(result).toEqual({ outcome: "stale", incidentId: ID });
    expect(table.get(incidentKey(ID))?.["status"]).toBe("open");
    expect(table.query(ID, "E#")).toHaveLength(0);
    expect(table.get(dedupLockKey(KEY))?.["lastResolveMs"]).toBe(Date.parse("2025-12-31T23:00:00Z"));
    expect(stops).toEqual([]);
    expect(capture.byMsg("resolve_ignored")).toHaveLength(1);
  });

  it("keeps the last resolve time as a monotonic maximum", async () => {
    await resolveIncident(deps(), resolveEvent("2026-01-02T00:00:00Z"));
    await resolveIncident(deps(), resolveEvent("2026-01-01T00:00:00Z", "r-2"));
    expect(table.get(dedupLockKey(KEY))?.["lastResolveMs"]).toBe(Date.parse("2026-01-02T00:00:00Z"));
  });

  it("writes nothing but the resolve time when no incident is open", async () => {
    const result = await resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"));
    expect(result).toEqual({ outcome: "none_open" });
    expect(table.query(ID)).toHaveLength(0);
    expect(stops).toEqual([]);
    expect(lights).toEqual([]);
  });

  it("writes no second light_set or closed for a repeated resolve", async () => {
    seedOpen();
    await resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"));
    const again = await resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"));
    expect(again).toEqual({ outcome: "none_open" });
    expect(table.query(ID, "E#")).toHaveLength(2);
    expect(lights).toHaveLength(1);
  });

  it("finishes the stop on a repeated resolve after the first stop failed", async () => {
    seedOpen();
    stopError = new Error("boom");
    await expect(resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"))).rejects.toThrow("boom");
    expect(table.get(incidentKey(ID))?.["status"]).toBe("closed");
    stopError = undefined;
    await resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"));
    expect(stops).toHaveLength(2);
    expect(table.query(ID, "E#")).toHaveLength(2);
  });

  it("treats a missing execution as a no-op", async () => {
    seedOpen();
    stopError = Object.assign(new Error("gone"), { name: "ExecutionDoesNotExist" });
    await expect(resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"))).resolves.toMatchObject({
      outcome: "closed",
    });
  });

  it("re-reads after a concurrent counter advance and closes after it with no gap", async () => {
    seedOpen(3);
    // A competing timeline write commits just before the close transaction (counter 3 -> 4).
    table.setBeforeWriteHook((ctx) => {
      if (ctx.kind === "transact" && ctx.keys.some((k) => k.sk.startsWith("E#"))) {
        table.put({ ...table.get(incidentKey(ID))!, seqCounter: 4 });
        table.put({ pk: ID, sk: "E#0000000004", seq: 4, type: "escalated", incidentId: ID });
      }
    });
    const result = await resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"));
    expect(result.outcome).toBe("closed");
    expect(table.query(ID, "E#").map((e) => [e["seq"], e["type"]])).toEqual([
      [4, "escalated"],
      [5, "light_set"],
      [6, "closed"],
    ]);
    expect(capture.byMsg("timeline_write_retry")).toHaveLength(1);
  });

  it("lets no later timeline write land after closed", async () => {
    seedOpen(3);
    await resolveIncident(deps(), resolveEvent("2026-01-01T00:05:00Z"));
    const r = await writeTimelineEvent(asyncStore(table), ID, "escalated:1", { type: "escalated", tier: 1 });
    expect(r.outcome).toBe("not_open");
    expect(table.query(ID, "E#")).toHaveLength(2);
  });
});
