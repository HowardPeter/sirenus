// Feature: escalation-engine, Property 2: Ordering guards
// **Validates: Requirements 2.4, 2.5, 2.6, 2.7, 6.6**
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenIncidentEvent, ResolveIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { openIncident, type ExecutionStarter } from "../../engine/open.js";
import { resolveIncident, type ExecutionStopper } from "../../engine/resolve.js";
import { dedupLockKey } from "../../engine/table.js";

const KEY = "alarm-p2";
const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const ENV = { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" };
const BASE_MS = Date.parse("2026-01-01T00:00:00Z");
const now = () => new Date("2026-01-01T01:00:00.000Z");

interface Ev {
  readonly action: "open" | "resolve";
  readonly offsetSec: number;
}

/** The same set of events (with unique ids) in an arbitrary delivery order. Equal times are allowed. */
const deliveryArb = fc
  .array(
    fc.record({ action: fc.constantFrom("open" as const, "resolve" as const), offsetSec: fc.integer({ min: 0, max: 6 }) }),
    { minLength: 1, maxLength: 10 },
  )
  .chain((events) => fc.shuffledSubarray(events, { minLength: events.length, maxLength: events.length }));

const iso = (offsetSec: number) => new Date(BASE_MS + offsetSec * 1000).toISOString();

function openEvent(id: string, offsetSec: number): OpenIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: id,
    action: "open",
    level: 2,
    dedupKey: KEY,
    source: { kind: "manual", ref: "r" },
    summary: "Checkout errors are high.",
    occurredAt: iso(offsetSec),
  };
}

function resolveEvent(id: string, offsetSec: number): ResolveIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: id,
    action: "resolve",
    dedupKey: KEY,
    source: { kind: "manual", ref: "r" },
    summary: "ok",
    occurredAt: iso(offsetSec),
  };
}

let capture: ConsoleCapture;
beforeAll(() => {
  capture = captureConsole();
});
afterAll(() => capture.restore());

describe("Feature: escalation-engine, Property 2: Ordering guards", () => {
  it("never opens older than the last resolve and never closes with a resolve older than the open", async () => {
    await fc.assert(
      fc.asyncProperty(deliveryArb, async (events: Ev[]) => {
        const table = new MemoryTable();
        const store = asyncStore(table);
        const executions = new Set<string>();
        const starter: ExecutionStarter = {
          async startExecution(p) {
            executions.add(p.name);
            return {};
          },
        };
        const stopper: ExecutionStopper = { async stopExecution() {} };
        let n = 0;
        const openDeps = { store, starter, stateMachineArn: ARN, env: ENV, now, newIncidentId: () => `inc-${++n}` };
        const resolveDeps = {
          store,
          executions: stopper,
          stateMachineArn: ARN,
          now,
          sleep: async () => {},
          applyLight: async () => {},
        };

        // Reference model of the guards.
        let lastResolveMs: number | undefined;
        let openMs: number | undefined;
        let created = 0;

        for (const [i, ev] of events.entries()) {
          const ms = BASE_MS + ev.offsetSec * 1000;
          if (ev.action === "open") {
            const outcome = await openIncident(openDeps, openEvent(`e-${i}`, ev.offsetSec));
            if (lastResolveMs !== undefined && ms < lastResolveMs) {
              expect(outcome).toBe("late_ignored"); // 2.6
            } else if (openMs !== undefined) {
              expect(outcome).toBe("duplicate");
            } else {
              expect(outcome).toBe("created");
              openMs = ms;
              created += 1;
            }
          } else {
            const outcome = await resolveIncident(resolveDeps, resolveEvent(`e-${i}`, ev.offsetSec));
            lastResolveMs = Math.max(lastResolveMs ?? ms, ms); // 2.5
            if (openMs === undefined) {
              expect(outcome.outcome).toBe("none_open"); // 2.7
            } else if (ms < openMs) {
              expect(outcome.outcome).toBe("stale"); // 2.4, 6.6
            } else {
              expect(outcome.outcome).toBe("closed");
              openMs = undefined;
            }
          }
          const lock = table.get(dedupLockKey(KEY));
          expect(lock?.["lastResolveMs"]).toBe(lastResolveMs);
          expect(lock?.["openOccurredAtMs"]).toBe(openMs);
        }

        expect(table.scan().filter((it) => it.sk === "INCIDENT")).toHaveLength(created);
        expect(executions.size).toBe(created);
      }),
      { numRuns: 100 },
    );
  });
});
