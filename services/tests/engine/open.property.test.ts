// Feature: escalation-engine, Property 1: One incident per key
// **Validates: Requirements 1.1, 2.1, 2.2, 2.3, 2.8**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenIncidentEvent, ResolveIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { openIncident, type ExecutionStarter, type OpenDeps, type StartExecutionParams } from "../../engine/open.js";
import { resolveIncident } from "../../engine/resolve.js";

const ENV = { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" };
const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const NOW = new Date("2026-01-01T01:00:00.000Z");
const BASE_MS = Date.parse("2026-01-01T00:00:00Z");
const KEYS = ["key-a", "key-b"] as const;

/** Fake Step Functions: one execution per name, like a Standard state machine. */
class FakeSfn implements ExecutionStarter {
  readonly executions = new Set<string>();
  async startExecution(params: StartExecutionParams): Promise<unknown> {
    if (this.executions.has(params.name)) {
      throw Object.assign(new Error("exists"), { name: "ExecutionAlreadyExists" });
    }
    this.executions.add(params.name);
    return {};
  }
}

type Op =
  | { readonly kind: "open"; readonly n: number }
  | { readonly kind: "resolve"; readonly key: number; readonly at: number };

const iso = (offsetSeconds: number) => new Date(BASE_MS + offsetSeconds * 1000).toISOString().replace(".000Z", "Z");

/** The same `eventId` always carries the same content, as with an adapter retry. */
function openEvent(n: number): OpenIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: `evt-${n}`,
    action: "open",
    level: 2,
    dedupKey: KEYS[n % KEYS.length]!,
    source: { kind: "manual", ref: "ref" },
    summary: "Checkout errors are high.",
    occurredAt: iso(n),
  };
}

function resolveEvent(key: number, at: number, i: number): ResolveIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: `res-${i}`,
    action: "resolve",
    dedupKey: KEYS[key]!,
    source: { kind: "manual", ref: "ref" },
    summary: "ok",
    occurredAt: iso(at),
  };
}

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 3, arbitrary: fc.record({ kind: fc.constant("open" as const), n: fc.integer({ min: 0, max: 5 }) }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("resolve" as const),
      key: fc.integer({ min: 0, max: KEYS.length - 1 }),
      at: fc.integer({ min: 0, max: 8 }),
    }),
  },
);

/** Operations in groups: a group runs concurrently, groups run one after another. */
const groupsArb = fc.array(fc.array(opArb, { minLength: 1, maxLength: 4 }), { minLength: 1, maxLength: 6 });

/** A failed accept answers 500 and the adapter resends the same event (3.2). A lock race is such a failure. */
async function openWithAdapterRetry(deps: OpenDeps, event: OpenIncidentEvent): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await openIncident(deps, event);
      return;
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => capture.restore());

describe("Feature: escalation-engine, Property 1: One incident per key", () => {
  it("keeps at most one open incident per dedupKey and one execution per incident", async () => {
    await fc.assert(
      fc.asyncProperty(groupsArb, async (groups) => {
        const table = new MemoryTable();
        const sfn = new FakeSfn();
        const store = asyncStore(table);
        let counter = 0;
        const openDeps = {
          store,
          starter: sfn,
          stateMachineArn: ARN,
          env: ENV,
          now: () => NOW,
          newIncidentId: () => `inc-${++counter}`,
        };
        const resolveDeps = {
          store,
          executions: { stopExecution: async () => {} },
          stateMachineArn: ARN,
          now: () => NOW,
          sleep: async () => {},
          applyLight: async () => {},
        };

        let seq = 0;
        for (const group of groups) {
          await Promise.all(
            group.map((op) =>
              op.kind === "open"
                ? openWithAdapterRetry(openDeps, openEvent(op.n))
                : resolveIncident(resolveDeps, resolveEvent(op.key, op.at, seq++)),
            ),
          );
        }

        const incidents = table.scan().filter((i) => i.sk === "INCIDENT");

        // One open incident per key, and it is the one the lock names (1.1, 2.2, 2.3).
        for (const key of KEYS) {
          const open = incidents.filter((i) => i["dedupKey"] === key && i["status"] === "open");
          expect(open.length).toBeLessThanOrEqual(1);
          const lock = table.get({ pk: `KEY#${key}`, sk: "STATE" });
          expect(lock?.["openIncidentId"]).toBe(open[0]?.pk);
        }

        // One incident per eventId (2.8) and one `opened` event each.
        const eventIds = incidents.map((i) => i["eventId"]);
        expect(new Set(eventIds).size).toBe(eventIds.length);
        for (const inc of incidents) {
          expect(table.query(inc.pk, "E#").filter((e) => e["type"] === "opened")).toHaveLength(1);
        }

        // At most one execution per incident, and none without an incident (2.1).
        const ids = new Set(incidents.map((i) => i.pk));
        expect(sfn.executions.size).toBeLessThanOrEqual(incidents.length);
        for (const name of sfn.executions) expect(ids.has(name)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });
});
