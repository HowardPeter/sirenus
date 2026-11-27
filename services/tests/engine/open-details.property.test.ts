// Feature: control-room-wire-fix, Property 3: Details stored within the budget
// Feature: control-room-wire-fix, Property 6: Engine paths unchanged
// **Validates: Requirements 2.8, 2.9, 2.12, 3.7**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenIncidentEvent, ResolveIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { openIncident, type ExecutionStarter, type OpenDeps } from "../../engine/open.js";
import { resolveIncident } from "../../engine/resolve.js";
import { dedupLockKey, incidentKey } from "../../engine/table.js";

const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const NOW = new Date("2026-01-01T00:00:10.000Z");
const BUDGET = 16384;
const OVERHEAD = Buffer.byteLength(JSON.stringify({ s: "" }), "utf8");

class OkSfn implements ExecutionStarter {
  async startExecution(): Promise<unknown> {
    return {};
  }
}

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => capture.restore());

function makeDeps(table: MemoryTable): OpenDeps {
  let counter = 0;
  return {
    store: asyncStore(table),
    starter: new OkSfn(),
    stateMachineArn: ARN,
    env: { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" },
    now: () => NOW,
    newIncidentId: () => `inc-${++counter}`,
  };
}

function openEvent(details?: Record<string, unknown>, overrides: Partial<OpenIncidentEvent> = {}): OpenIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: "evt-1",
    action: "open",
    level: 2,
    dedupKey: "key-1",
    source: { kind: "manual", ref: "ref-1" },
    summary: "Checkout errors are high.",
    occurredAt: "2026-01-01T00:00:00Z",
    ...(details === undefined ? {} : { details }),
    ...overrides,
  } as OpenIncidentEvent;
}

const sizeOf = (d: unknown) => Buffer.byteLength(JSON.stringify(d), "utf8");

/** A details object of exactly `bytes` JSON bytes: about `share` of the room is "€" (3 bytes each), the rest ASCII. */
function detailsOf(bytes: number, share: number): Record<string, unknown> {
  const room = bytes - OVERHEAD;
  const multi = Math.floor((room * share) / 3);
  return { s: "€".repeat(multi) + "x".repeat(room - multi * 3) };
}

const sizeArb = fc.oneof(
  fc.constantFrom(BUDGET - 1, BUDGET, BUDGET + 1),
  fc.integer({ min: BUDGET - 200, max: BUDGET + 200 }),
  fc.integer({ min: OVERHEAD, max: 40000 }),
);
const detailsArb = fc
  .tuple(sizeArb, fc.double({ min: 0, max: 1, noNaN: true }))
  .map(([bytes, share]) => detailsOf(bytes, share));

describe("Feature: control-room-wire-fix, Property 3: Details stored within the budget", () => {
  it("generator hits the exact sizes it asks for", () => {
    for (const n of [BUDGET - 1, BUDGET, BUDGET + 1]) expect(sizeOf(detailsOf(n, 0.7))).toBe(n);
  });

  it("stores details within the budget, drops them above it, always opens, logs one drop line per created incident", async () => {
    await fc.assert(
      fc.asyncProperty(detailsArb, async (details) => {
        capture.clear();
        const table = new MemoryTable();
        const deps = makeDeps(table);
        const bytes = sizeOf(details);
        await expect(openIncident(deps, openEvent(details))).resolves.toBe("created");

        const item = table.get(incidentKey("inc-1"));
        expect(item).toBeDefined();
        const drops = capture.byMsg("incident_details_dropped");
        if (bytes <= BUDGET) {
          expect(item).toMatchObject({ details });
          expect(drops).toHaveLength(0);
        } else {
          expect(item).not.toHaveProperty("details");
          expect(drops).toHaveLength(1);
          expect(drops[0]!.parsed).toEqual({ msg: "incident_details_dropped", incidentId: "inc-1", bytes });
        }

        // A retried or duplicate open creates nothing and logs no further drop line.
        await expect(openIncident(deps, openEvent(details))).resolves.toBe("duplicate");
        await expect(openIncident(deps, openEvent(details, { eventId: "evt-2" }))).resolves.toBe("duplicate");
        expect(capture.byMsg("incident_details_dropped")).toHaveLength(bytes <= BUDGET ? 0 : 1);
      }),
      { numRuns: 100 },
    );
  });

  it("a late open logs no drop line and creates no incident", async () => {
    await fc.assert(
      fc.asyncProperty(detailsArb, async (details) => {
        capture.clear();
        const table = new MemoryTable();
        table.put({ ...dedupLockKey("key-1"), lastResolveMs: Date.parse("2026-01-01T00:05:00Z") });
        await expect(openIncident(makeDeps(table), openEvent(details))).resolves.toBe("late_ignored");
        expect(table.get(incidentKey("inc-1"))).toBeUndefined();
        expect(capture.byMsg("incident_details_dropped")).toHaveLength(0);
      }),
      { numRuns: 100 },
    );
  });
});

describe("Feature: control-room-wire-fix, Property 6: Engine paths unchanged (with details)", () => {
  it("a resolve with any details writes the same items as without and stores no details", async () => {
    await fc.assert(
      fc.asyncProperty(detailsArb, async (resolveDetails) => {
        const run = async (withDetails: boolean) => {
          const table = new MemoryTable();
          const deps = makeDeps(table);
          await openIncident(deps, openEvent());
          const resolve = {
            schemaVersion: "0",
            eventId: "res-1",
            action: "resolve",
            dedupKey: "key-1",
            source: { kind: "manual", ref: "ref-1" },
            summary: "ok",
            occurredAt: "2026-01-01T00:00:05Z",
            ...(withDetails ? { details: resolveDetails } : {}),
          } as ResolveIncidentEvent;
          await resolveIncident(
            {
              store: deps.store,
              executions: { stopExecution: async () => {} },
              stateMachineArn: ARN,
              now: () => NOW,
              sleep: async () => {},
              applyLight: async () => {},
            },
            resolve,
          );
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

  it("an open without details writes no details and logs no drop line", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1, maxLength: 30 }).filter((s) => s.trim() !== ""), async (summary) => {
        capture.clear();
        const table = new MemoryTable();
        await openIncident(makeDeps(table), openEvent(undefined, { summary }));
        for (const stored of table.scan()) expect(stored).not.toHaveProperty("details");
        expect(capture.byMsg("incident_details_dropped")).toHaveLength(0);
      }),
      { numRuns: 100 },
    );
  });
});
