import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { openIncident, type ExecutionStarter, type OpenDeps } from "../../engine/open.js";
import { LIST_PARTITION, buildListSk, incidentKey, timelineEventKey } from "../../engine/table.js";

const ENV = { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" };
const NOW = new Date("2026-01-01T00:00:10.000Z");

const starter: ExecutionStarter = { startExecution: async () => ({}) };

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

let table: MemoryTable;
let deps: OpenDeps;
let capture: ConsoleCapture;

beforeEach(() => {
  table = new MemoryTable();
  deps = {
    store: asyncStore(table),
    starter,
    stateMachineArn: "arn:aws:states:us-east-1:000000000000:stateMachine:test",
    env: ENV,
    now: () => NOW,
    newIncidentId: () => "inc-1",
  };
  capture = captureConsole();
});
afterEach(() => capture.restore());

describe("openIncident source and list attributes", () => {
  it("stores source kind and ref from the opening event", async () => {
    await openIncident(deps, openEvent({ source: { kind: "cloudwatch", ref: "alarm-7" } }));
    expect(table.get(incidentKey("inc-1"))?.["source"]).toEqual({ kind: "cloudwatch", ref: "alarm-7" });
  });

  it("stores the constant list partition and the list sort key built from occurredAt and id", async () => {
    await openIncident(deps, openEvent());
    const item = table.get(incidentKey("inc-1"));
    expect(item?.["listPk"]).toBe(LIST_PARTITION);
    expect(item?.["listSk"]).toBe(buildListSk(Date.parse("2026-01-01T00:00:00Z"), "inc-1"));
  });

  it("keeps the incident event fields unchanged and the timeline holds only the opened event", async () => {
    await openIncident(deps, openEvent());
    expect(table.get(incidentKey("inc-1"))).toMatchObject({
      status: "open",
      level: 2,
      tierStage: "tier1",
      seqCounter: 1,
      eventId: "evt-1",
      dedupKey: "key-1",
      summary: "Checkout errors are high.",
    });
    expect(table.get(timelineEventKey("inc-1", 1))).toMatchObject({ type: "opened", seq: 1 });
    expect(table.get(timelineEventKey("inc-1", 2))).toBeUndefined();
  });
});
