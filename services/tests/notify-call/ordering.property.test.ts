import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { incidentKey, rosterEntryKey, type Tier } from "../../engine/table";
import type { TableStore } from "../../engine/store";
import {
  FLOW_ID_SUFFIX,
  INSTANCE_ID_SUFFIX,
  SOURCE_NUMBER_SUFFIX,
  VOICE_SUFFIX,
} from "../../notify-call/config";
import { notifyCall, type NotifyCallDeps } from "../../notify-call/handler";
import type { StartContactInput } from "../../notify-call/real-call";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { createFakeConnect } from "../support/fake-connect";
import { createFakeSsm } from "../support/fake-ssm";
import { MemoryTable } from "../support/memory-table";

// Feature: voice-operator, Property 3: Connect is asked only after call_requested and the token store, never for a closed or acked incident
// Validates: Requirements 2.5, 2.9

const NUM_RUNS = 100;
const ID = "inc-1";
const PREFIX = "/sirenus/dev";
const TOKEN = "TOKEN-1";

type Scenario =
  | "open"
  | "closed"
  | "acked"
  | "stage_moved"
  | "no_roster"
  | "closes_after_token"
  | "acked_after_token";

const scenarioArb = fc.constantFrom<Scenario>(
  "open",
  "closed",
  "acked",
  "stage_moved",
  "no_roster",
  "closes_after_token",
  "acked_after_token",
);

let logs: ConsoleCapture;
beforeEach(() => {
  logs = captureConsole();
});
afterEach(() => logs.restore());

function setup(scenario: Scenario, tier: Tier, level: number) {
  const table = new MemoryTable();
  const stage = scenario === "stage_moved" ? `tier${tier === 1 ? 2 : 1}` : `tier${tier}`;
  table.put({
    ...incidentKey(ID),
    status: scenario === "closed" ? "closed" : "open",
    seqCounter: 1,
    level,
    tierStage: stage,
    started: true,
    summary: "Error budget burning fast",
    occurredAt: new Date(Date.now() - 90_000).toISOString(),
    ...(scenario === "acked" && { ack: { tier, channel: "web" } }),
  });
  if (scenario !== "no_roster") {
    table.put({
      ...rosterEntryKey(tier),
      name: "Ada",
      role: tier === 1 ? "primary" : "secondary",
      tier,
      phoneParameterName: `${PREFIX}/oncall/tier${tier}`,
    });
  }

  const ssm = createFakeSsm({
    values: {
      [`${PREFIX}/oncall/tier${tier}`]: "placeholder-destination",
      [`${PREFIX}${INSTANCE_ID_SUFFIX}`]: "placeholder-instance",
      [`${PREFIX}${FLOW_ID_SUFFIX}`]: "placeholder-flow",
      [`${PREFIX}${SOURCE_NUMBER_SUFFIX}`]: "placeholder-source",
      [`${PREFIX}${VOICE_SUFFIX}`]: JSON.stringify({ voiceId: "Matthew", engine: "generative" }),
    },
  });

  // At each Connect request, record what the table held at that moment.
  const snapshots: { callRequested: boolean; tokenStored: boolean; open: boolean; acked: boolean }[] = [];
  const connect = createFakeConnect();
  const real = {
    ssm,
    connect: {
      startOutboundVoiceContact: (input: StartContactInput) => {
        const incident = table.get(incidentKey(ID));
        snapshots.push({
          callRequested: table.query(ID, "E#").some((e) => e["type"] === "call_requested" && e["tier"] === tier),
          tokenStored: incident?.["waitToken"] === TOKEN,
          open: incident?.["status"] === "open",
          acked: incident?.["ack"] !== undefined,
        });
        return connect.startOutboundVoiceContact({ ...input });
      },
    },
  };

  // Changes the incident right after the token store, before the real fork re-reads it.
  const base = asyncStore(table);
  const store: TableStore = {
    getItem: (key) => base.getItem(key),
    async transactWrite(ops) {
      await base.transactWrite(ops);
      const storesToken = ops.some((op) => op.kind === "update" && op.set?.["waitToken"] === TOKEN);
      if (!storesToken) return;
      const current = table.get(incidentKey(ID));
      if (!current) return;
      if (scenario === "closes_after_token") table.put({ ...current, status: "closed" });
      else if (scenario === "acked_after_token") table.put({ ...current, ack: { tier, channel: "web" } });
    },
  };

  const failures: string[] = [];
  const deps: NotifyCallDeps = {
    store,
    failures: {
      async sendTaskFailure(_token, error) {
        failures.push(error);
      },
    },
    timeline: { sleep: async () => {} },
    env: { CALL_MODE: "real", SSM_PREFIX: PREFIX },
    real,
  };
  return { deps, connect, snapshots, failures };
}

describe("Property 3: call ordering", () => {
  it("baseline: an open, unacked incident is dialled once, after call_requested and the token store", async () => {
    const { deps, connect, snapshots } = setup("open", 1, 2);
    await notifyCall(deps, { incidentId: ID, tier: 1, taskToken: TOKEN });
    expect(connect.requests).toHaveLength(1);
    expect(snapshots).toEqual([{ callRequested: true, tokenStored: true, open: true, acked: false }]);
  });

  it("for any incident state, Connect is asked only after call_requested and the token store, never when closed or acked", async () => {
    await fc.assert(
      fc.asyncProperty(
        scenarioArb,
        fc.constantFrom<Tier>(1, 2),
        fc.constantFrom(1, 2, 3),
        async (scenario, tier, level) => {
          const { deps, connect, snapshots, failures } = setup(scenario, tier, level);
          await notifyCall(deps, { incidentId: ID, tier, taskToken: TOKEN });

          for (const s of snapshots) {
            expect(s).toEqual({ callRequested: true, tokenStored: true, open: true, acked: false });
          }
          expect(connect.requests).toHaveLength(snapshots.length);
          if (scenario === "open") {
            expect(connect.requests).toHaveLength(1);
            expect(failures).toEqual([]);
          } else {
            expect(connect.requests).toHaveLength(0);
          }
          if (scenario === "no_roster") expect(failures).toEqual(["NoRosterEntry"]);
          if (scenario === "closed") expect(failures).toEqual(["IncidentNotOpen"]);
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });
});
