import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable, TransactionCancelledError } from "../support/memory-table";
import { openIncident, type ExecutionStarter, type OpenDeps } from "../../engine/open.js";
import { dedupLockKey, incidentKey } from "../../engine/table.js";

// Exploration test, Property 3 (control-room-wire-fix task 4): details within the budget are stored.
// Expected to FAIL on unfixed code: the engine drops `details`.

const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const NOW = new Date("2026-01-01T00:00:10.000Z");

class OkSfn implements ExecutionStarter {
  async startExecution(): Promise<unknown> {
    return {};
  }
}

let table: MemoryTable;
let deps: OpenDeps;
let capture: ConsoleCapture;

beforeEach(() => {
  table = new MemoryTable();
  let counter = 0;
  deps = {
    store: asyncStore(table),
    starter: new OkSfn(),
    stateMachineArn: ARN,
    env: { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" },
    now: () => NOW,
    newIncidentId: () => `inc-${++counter}`,
  };
  capture = captureConsole();
});
afterEach(() => capture.restore());

/** A details object whose JSON text is exactly `bytes` bytes long. */
function detailsOfBytes(bytes: number): Record<string, unknown> {
  const overhead = Buffer.byteLength(JSON.stringify({ s: "" }), "utf8");
  return { s: "x".repeat(bytes - overhead) };
}

function openEvent(overrides: Partial<OpenIncidentEvent> = {}): OpenIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: "evt-1",
    action: "open",
    level: 2,
    dedupKey: "key-1",
    source: { kind: "manual", ref: "ref-1" },
    summary: "Checkout errors are high.",
    occurredAt: "2026-01-01T00:00:00Z",
    ...overrides,
  } as OpenIncidentEvent;
}

describe("details budget and drop log", () => {
  it("self-check: helper builds exact sizes", () => {
    for (const n of [16383, 16384, 16385]) {
      expect(Buffer.byteLength(JSON.stringify(detailsOfBytes(n)), "utf8")).toBe(n);
    }
  });

  it.each([16383, 16384])("stores details of %i bytes and logs no drop", async (n) => {
    const details = detailsOfBytes(n);
    await expect(openIncident(deps, openEvent({ details }))).resolves.toBe("created");
    expect(table.get(incidentKey("inc-1"))).toMatchObject({ details });
    expect(capture.byMsg("incident_details_dropped")).toHaveLength(0);
  });

  it("drops details of 16385 bytes, opens the incident and logs one line with incidentId and bytes only", async () => {
    await expect(openIncident(deps, openEvent({ details: detailsOfBytes(16385) }))).resolves.toBe("created");
    const item = table.get(incidentKey("inc-1"));
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty("details");
    const lines = capture.byMsg("incident_details_dropped");
    expect(lines).toHaveLength(1);
    expect(lines[0]!.parsed).toEqual({ msg: "incident_details_dropped", incidentId: "inc-1", bytes: 16385 });
  });

  it("writes no drop line for an oversized duplicate event", async () => {
    await openIncident(deps, openEvent());
    capture.clear();
    await expect(openIncident(deps, openEvent({ details: detailsOfBytes(16385) }))).resolves.toBe("duplicate");
    expect(capture.byMsg("incident_details_dropped")).toHaveLength(0);
  });

  it("writes no drop line for an oversized late event", async () => {
    table.put({ ...dedupLockKey("key-1"), lastResolveMs: Date.parse("2026-01-01T00:05:00Z") });
    await expect(openIncident(deps, openEvent({ details: detailsOfBytes(16385) }))).resolves.toBe("late_ignored");
    expect(capture.byMsg("incident_details_dropped")).toHaveLength(0);
  });

  it("writes no drop line for an oversized level 1 event", async () => {
    await expect(openIncident(deps, openEvent({ level: 1, details: detailsOfBytes(16385) }))).resolves.toBe(
      "level1_ignored",
    );
    expect(capture.byMsg("incident_details_dropped")).toHaveLength(0);
  });

  it("writes no drop line when the transaction is cancelled", async () => {
    const real = asyncStore(table);
    const cancelling = {
      ...real,
      getItem: real.getItem.bind(real),
      transactWrite: async () => {
        throw new TransactionCancelledError(["ConditionalCheckFailed"]);
      },
    };
    await expect(
      openIncident({ ...deps, store: cancelling }, openEvent({ details: detailsOfBytes(16385) })),
    ).rejects.toThrow();
    expect(capture.byMsg("incident_details_dropped")).toHaveLength(0);
  });
});

describe("open with details (exploration)", () => {
  it("stores a 2 KB details object on the incident item", async () => {
    const details = { blob: "x".repeat(2048), nested: { a: 1 } };
    const event = {
      schemaVersion: "0",
      eventId: "evt-1",
      action: "open",
      level: 2,
      dedupKey: "key-1",
      source: { kind: "manual", ref: "ref-1" },
      summary: "Checkout errors are high.",
      occurredAt: "2026-01-01T00:00:00Z",
      details,
    } as OpenIncidentEvent;

    await expect(openIncident(deps, event)).resolves.toBe("created");
    expect(table.get(incidentKey("inc-1"))).toMatchObject({ details });
  });
});
