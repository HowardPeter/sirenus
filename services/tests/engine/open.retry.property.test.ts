// Feature: escalation-engine, Property 3: Retry after partial failure
// **Validates: Requirements 2.9, 3.2, 3.3, 3.4, 3.5**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { openIncident, type ExecutionStarter, type OpenDeps, type StartExecutionParams } from "../../engine/open.js";
import { incidentKey } from "../../engine/table.js";

const ENV = { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" };
const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";

/** Fake Step Functions with one execution per name; a single call can fail before or after it took effect. */
class FakeSfn implements ExecutionStarter {
  readonly executions = new Set<string>();
  calls = 0;
  failAt: { call: number; mode: "before" | "after" } | undefined;
  async startExecution(params: StartExecutionParams): Promise<unknown> {
    this.calls += 1;
    const fail = this.failAt?.call === this.calls ? this.failAt.mode : undefined;
    if (fail === "before") throw new Error("ThrottlingException");
    if (this.executions.has(params.name)) {
      const err = new Error("exists");
      err.name = "ExecutionAlreadyExists";
      throw err;
    }
    this.executions.add(params.name);
    if (fail === "after") throw new Error("ResponseLost");
    return {};
  }
}

type Failure =
  | { kind: "write"; index: number; mode: "before" | "after" }
  | { kind: "conflict"; index: number }
  | { kind: "start"; call: number; mode: "before" | "after" };

// A clean open makes 2 table writes (create, mark started) and 1 start.
const failureArb: fc.Arbitrary<Failure> = fc.oneof(
  fc.record({
    kind: fc.constant("write" as const),
    index: fc.integer({ min: 1, max: 2 }),
    mode: fc.constantFrom("before" as const, "after" as const),
  }),
  fc.record({ kind: fc.constant("conflict" as const), index: fc.integer({ min: 1, max: 2 }) }),
  fc.record({
    kind: fc.constant("start" as const),
    call: fc.constant(1),
    mode: fc.constantFrom("before" as const, "after" as const),
  }),
);

const idArb = fc.stringMatching(/^[a-z0-9-]{1,20}$/);

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => capture.restore());

describe("Feature: escalation-engine, Property 3", () => {
  it("a single failure at any write or start step, then a retry, leaves one incident and one execution", async () => {
    await fc.assert(
      fc.asyncProperty(failureArb, idArb, idArb, async (failure, eventId, dedupKey) => {
        const table = new MemoryTable();
        const sfn = new FakeSfn();
        let counter = 0;
        const deps: OpenDeps = {
          store: asyncStore(table),
          starter: sfn,
          stateMachineArn: ARN,
          env: ENV,
          now: () => new Date("2026-01-01T00:00:10.000Z"),
          newIncidentId: () => `inc-${++counter}`,
        };
        const event: OpenIncidentEvent = {
          schemaVersion: "0",
          eventId,
          action: "open",
          level: 2,
          dedupKey,
          source: { kind: "manual", ref: "ref-1" },
          summary: "Checkout errors are high.",
          occurredAt: "2026-01-01T00:00:00Z",
        };

        if (failure.kind === "write") table.failWriteAt(failure.index, failure.mode);
        else if (failure.kind === "conflict") table.setConflictRule((ctx) => ctx.index === failure.index);
        else sfn.failAt = { call: failure.call, mode: failure.mode };

        // The first attempt may fail (accept would answer 500) or still succeed.
        await openIncident(deps, event).catch(() => undefined);
        // The adapter retries the same event; the single failure is spent.
        await expect(openIncident(deps, event)).resolves.toMatch(/^(created|recovered|duplicate)$/);

        const incidents = table.scan().filter((i) => i.sk === "INCIDENT");
        expect(incidents).toHaveLength(1);
        const id = incidents[0]!.pk;
        expect(sfn.executions).toEqual(new Set([id]));
        expect(table.get(incidentKey(id))).toMatchObject({ status: "open", started: true });
        expect(table.query(id, "E#")).toHaveLength(1);
      }),
      { numRuns: 200 },
    );
  });
});
