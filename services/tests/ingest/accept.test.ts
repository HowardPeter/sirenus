import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentEventV0 } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { dedupLockKey, incidentKey } from "../../engine/table";
import { createAccept, type EngineDeps } from "../../ingest/accept";

const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const ENV = { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" };

const open: IncidentEventV0 = {
  schemaVersion: "0",
  eventId: "evt-1",
  action: "open",
  level: 2,
  dedupKey: "key-1",
  source: { kind: "manual", ref: "ref-1" },
  summary: "Checkout errors are high.",
  occurredAt: "2026-01-01T00:00:00Z",
};
const resolve: IncidentEventV0 = {
  schemaVersion: "0",
  eventId: "evt-2",
  action: "resolve",
  dedupKey: "key-1",
  source: { kind: "manual", ref: "ref-1" },
  summary: "Checkout errors are back to normal.",
  occurredAt: "2026-01-01T00:05:00Z",
};

let table: MemoryTable;
let starts: string[];
let stops: string[];
let startError: Error | undefined;
let deps: EngineDeps;

beforeEach(() => {
  table = new MemoryTable();
  starts = [];
  stops = [];
  startError = undefined;
  const store = asyncStore(table);
  deps = {
    open: {
      store,
      stateMachineArn: ARN,
      env: ENV,
      starter: {
        async startExecution(p) {
          if (startError) throw startError;
          starts.push(p.name);
        },
      },
    },
    resolve: {
      store,
      stateMachineArn: ARN,
      executions: {
        async stopExecution(arn) {
          stops.push(arn);
        },
      },
      applyLight: async () => {},
    },
  };
});

describe("accept", () => {
  it("builds its dependencies lazily and once", async () => {
    const getDeps = vi.fn(() => deps);
    const accept = createAccept(getDeps);
    expect(getDeps).not.toHaveBeenCalled();
    await accept(open);
    await accept({ ...open, eventId: "evt-3" });
    expect(getDeps).toHaveBeenCalledTimes(1);
  });

  it("routes an open event to the open path", async () => {
    await createAccept(() => deps)(open);
    expect(starts).toHaveLength(1);
    expect(table.get(dedupLockKey("key-1"))).toMatchObject({ openIncidentId: starts[0] });
  });

  it("routes a resolve event to the resolve path", async () => {
    const accept = createAccept(() => deps);
    await accept(open);
    await accept(resolve);
    expect(table.get(incidentKey(starts[0]!))).toMatchObject({ status: "closed" });
    expect(stops).toHaveLength(1);
  });

  it("rejects when the engine throws so ingest answers 500", async () => {
    startError = new Error("ThrottlingException");
    await expect(createAccept(() => deps)(open)).rejects.toThrow("ThrottlingException");
  });

  it("rejects when configuration is missing", async () => {
    const accept = createAccept(() => {
      throw new Error("missing configuration: TABLE_NAME");
    });
    await expect(accept(open)).rejects.toThrow("TABLE_NAME");
  });
});
