import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { incidentKey, rosterEntryKey } from "../../engine/table";
import {
  INCIDENT_NOT_OPEN,
  NO_ROSTER_ENTRY,
  notifyCall,
  type NotifyCallDeps,
  type NotifyCallInput,
} from "../../notify-call/handler";

const ID = "inc-1";
const TOKEN = "TOKEN-SECRET-abc123";
const input = (over: Partial<NotifyCallInput> = {}): NotifyCallInput => ({
  incidentId: ID,
  tier: 1,
  taskToken: TOKEN,
  ...over,
});

let table: MemoryTable;
let failures: { token: string; error: string }[];
let deps: NotifyCallDeps;
let logs: ConsoleCapture;

function seedIncident(over: Record<string, unknown> = {}): void {
  table.put({
    ...incidentKey(ID),
    status: "open",
    seqCounter: 1,
    level: 2,
    tierStage: "tier1",
    started: true,
    ...over,
  });
}

function seedRoster(tier: 1 | 2): void {
  table.put({
    ...rosterEntryKey(tier),
    name: tier === 1 ? "Ada" : "Bob",
    role: tier === 1 ? "primary" : "secondary",
    tier,
    phoneParameterName: `/sirenus/dev/oncall/tier${tier}`,
  });
}

const events = () => table.query(ID, "E#");

beforeEach(() => {
  table = new MemoryTable();
  failures = [];
  deps = {
    store: asyncStore(table),
    failures: {
      async sendTaskFailure(token, error) {
        failures.push({ token, error });
      },
    },
    timeline: { sleep: async () => {} },
  };
  logs = captureConsole();
  seedIncident();
  seedRoster(1);
  seedRoster(2);
});

afterEach(() => logs.restore());

describe("notifyCall", () => {
  it("writes call_requested and stores the token", async () => {
    expect(await notifyCall(deps, input())).toEqual({ status: "requested", seq: 2 });
    expect(events()).toHaveLength(1);
    expect(events()[0]).toMatchObject({ type: "call_requested", tier: 1, name: "Ada", role: "primary" });
    expect(table.get(incidentKey(ID))?.["waitToken"]).toBe(TOKEN);
    expect(failures).toEqual([]);
    expect(logs.byMsg("call_requested_stub")).toHaveLength(1);
  });

  it("on a retry writes no second event but stores the new token", async () => {
    await notifyCall(deps, input());
    expect(await notifyCall(deps, input({ taskToken: "TOKEN-2" }))).toEqual({ status: "requested", seq: 2 });
    expect(events()).toHaveLength(1);
    expect(table.get(incidentKey(ID))?.["waitToken"]).toBe("TOKEN-2");
    expect(logs.byMsg("call_requested_stub")).toHaveLength(1);
  });

  it("calls tier 2 with its own entry while the incident is at tier 2", async () => {
    seedIncident({ tierStage: "tier2", level: 3 });
    await notifyCall(deps, input({ tier: 2 }));
    expect(events()[0]).toMatchObject({ type: "call_requested", tier: 2, name: "Bob", role: "secondary" });
    expect(table.get(incidentKey(ID))?.["waitToken"]).toBe(TOKEN);
  });

  it("fails with NoRosterEntry and writes nothing when the tier has no entry", async () => {
    table.delete(rosterEntryKey(1));
    expect(await notifyCall(deps, input())).toEqual({ status: "failed", error: NO_ROSTER_ENTRY });
    expect(failures).toEqual([{ token: TOKEN, error: "NoRosterEntry" }]);
    expect(events()).toHaveLength(0);
    expect(table.get(incidentKey(ID))?.["waitToken"]).toBeUndefined();
  });

  it("fails with IncidentNotOpen for a closed or missing incident", async () => {
    seedIncident({ status: "closed" });
    expect(await notifyCall(deps, input())).toEqual({ status: "failed", error: INCIDENT_NOT_OPEN });
    expect(await notifyCall(deps, input({ incidentId: "nope" }))).toEqual({
      status: "failed",
      error: INCIDENT_NOT_OPEN,
    });
    expect(failures.map((f) => f.error)).toEqual(["IncidentNotOpen", "IncidentNotOpen"]);
    expect(events()).toHaveLength(0);
  });

  it("fails with IncidentNotOpen and stores no token when the tier stage has moved on", async () => {
    seedIncident({ tierStage: "tier2" });
    await notifyCall(deps, input());
    expect(failures.map((f) => f.error)).toEqual(["IncidentNotOpen"]);
    expect(table.get(incidentKey(ID))?.["waitToken"]).toBeUndefined();
  });

  it("rejects malformed input", async () => {
    await expect(notifyCall(deps, { incidentId: ID, tier: 3, taskToken: TOKEN })).rejects.toThrow();
    expect(failures).toEqual([]);
  });

  it("never logs the token or reads a phone number", async () => {
    await notifyCall(deps, input());
    table.delete(rosterEntryKey(2));
    await notifyCall(deps, input({ tier: 2 }));
    expect(logs.lines().map((l) => l.raw).join("\n")).not.toContain(TOKEN);
    expect(JSON.stringify(table.scan())).not.toMatch(/\+\d{6,}/);
  });
});
