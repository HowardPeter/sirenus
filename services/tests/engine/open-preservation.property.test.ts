// Feature: control-room-wire-fix, Property 6: Engine paths unchanged
// **Validates: Requirements 2.12, 3.6, 3.7**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenIncidentEvent, ResolveIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { openIncident, type ExecutionStarter } from "../../engine/open.js";
import { resolveIncident } from "../../engine/resolve.js";
import { incidentKey } from "../../engine/table.js";

const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const NOW = new Date("2026-01-01T01:00:00.000Z");
const BASE_MS = Date.parse("2026-01-01T00:00:00Z");

class OkSfn implements ExecutionStarter {
  async startExecution(): Promise<unknown> {
    return {};
  }
}

const iso = (offsetSeconds: number) => new Date(BASE_MS + offsetSeconds * 1000).toISOString().replace(".000Z", "Z");
const text = fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim() !== "");
const idText = fc.stringMatching(/^[a-z0-9-]{1,20}$/);

const openArb = fc.record({
  eventId: idText,
  dedupKey: idText,
  // The contract allows levels 1 and 2; level 1 opens nothing, so 2 is the only opening level.
  level: fc.constant(2 as const),
  kind: idText,
  ref: text,
  summary: text,
  at: fc.integer({ min: 0, max: 3000 }),
});

const detailsArb = fc.option(
  fc.dictionary(fc.stringMatching(/^[a-z]{1,8}$/), fc.oneof(fc.string({ maxLength: 40 }), fc.integer())),
  { nil: undefined },
);

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => capture.restore());

function makeDeps(table: MemoryTable) {
  let counter = 0;
  const store = asyncStore(table);
  return {
    open: {
      store,
      starter: new OkSfn(),
      stateMachineArn: ARN,
      env: { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" },
      now: () => NOW,
      newIncidentId: () => `inc-${++counter}`,
    },
    resolve: {
      store,
      executions: { stopExecution: async () => {} },
      stateMachineArn: ARN,
      now: () => NOW,
      sleep: async () => {},
      applyLight: async () => {},
    },
  };
}

type OpenInput = typeof openArb extends fc.Arbitrary<infer T> ? T : never;

function openEventOf(o: OpenInput): OpenIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: o.eventId,
    action: "open",
    level: o.level,
    dedupKey: o.dedupKey,
    source: { kind: o.kind, ref: o.ref },
    summary: o.summary,
    occurredAt: iso(o.at),
  };
}

describe("Feature: control-room-wire-fix, Property 6: Engine paths unchanged", () => {
  it("an open event without details writes the incident item of today, with no details", async () => {
    await fc.assert(
      fc.asyncProperty(openArb, async (o) => {
        const table = new MemoryTable();
        const deps = makeDeps(table);
        await expect(openIncident(deps.open, openEventOf(o))).resolves.toBe("created");
        const item = table.get(incidentKey("inc-1"));
        expect(item).toEqual({
          ...incidentKey("inc-1"),
          status: "open",
          level: o.level,
          tierStage: "tier1",
          seqCounter: 1,
          started: true,
          eventId: o.eventId,
          dedupKey: o.dedupKey,
          occurredAt: iso(o.at),
          summary: o.summary,
          source: { kind: o.kind, ref: o.ref },
          listPk: item?.["listPk"],
          listSk: item?.["listSk"],
        });
        for (const stored of table.scan()) expect(stored).not.toHaveProperty("details");
      }),
      { numRuns: 100 },
    );
  });

  it("a resolve event writes the same items with and without details and never stores them", async () => {
    await fc.assert(
      fc.asyncProperty(openArb, detailsArb, fc.integer({ min: 1, max: 100 }), async (o, details, delta) => {
        const run = async (withDetails: boolean) => {
          const table = new MemoryTable();
          const deps = makeDeps(table);
          await openIncident(deps.open, openEventOf(o));
          const resolve: ResolveIncidentEvent = {
            schemaVersion: "0",
            eventId: `res-${o.eventId}`,
            action: "resolve",
            dedupKey: o.dedupKey,
            source: { kind: o.kind, ref: o.ref },
            summary: "ok",
            occurredAt: iso(o.at + delta),
            ...(withDetails && details !== undefined ? { details } : {}),
          };
          await resolveIncident(deps.resolve, resolve);
          return table.scan();
        };
        const without = await run(false);
        const withD = await run(true);
        expect(withD).toEqual(without);
        for (const stored of withD) expect(stored).not.toHaveProperty("details");
      }),
      { numRuns: 100 },
    );
  });
});
