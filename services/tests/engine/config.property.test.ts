// Feature: escalation-engine, Property 8: Input validation (Tier_Wait part)
// **Validates: Requirements 4.6, 4.7**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpenIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { readTierWaits } from "../../engine/config.js";
import { openIncident, type ExecutionStarter, type StartExecutionParams } from "../../engine/open.js";

const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const RUNS = { numRuns: 100 };

const validWait = fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER });

/** Values that are not a positive whole number, or are missing. */
const invalidWait: fc.Arbitrary<string | undefined> = fc.oneof(
  fc.constant(undefined),
  fc.constant(""),
  fc.constant("0"),
  fc.constant("00"),
  fc.integer({ min: Number.MIN_SAFE_INTEGER, max: -1 }).map(String),
  fc.integer({ min: 1, max: 100000 }).map((n) => `+${n}`),
  fc.integer({ min: 0, max: 1000 }).chain((a) => fc.integer({ min: 1, max: 99 }).map((b) => `${a}.${b}`)),
  fc.integer({ min: 1, max: 1000 }).map((n) => `${n}e1`),
  fc.integer({ min: 1, max: 1000 }).map((n) => ` ${n} `),
  fc.integer({ min: 1, max: 1000 }).map((n) => `${n}s`),
  fc.integer({ min: 1, max: 1000 }).map((n) => `0x${n.toString(16)}`),
  fc.constantFrom("NaN", "Infinity", "-Infinity", "abc", "1,5", "9".repeat(30)),
  fc.string({ maxLength: 12 }).filter((s) => !/^[0-9]+$/.test(s)),
);

const event: OpenIncidentEvent = {
  schemaVersion: "0",
  eventId: "evt-1",
  action: "open",
  level: 2,
  dedupKey: "key-1",
  source: { kind: "manual", ref: "ref-1" },
  summary: "Checkout errors are high.",
  occurredAt: "2026-01-01T00:00:00Z",
};

class CountingSfn implements ExecutionStarter {
  readonly calls: StartExecutionParams[] = [];
  async startExecution(params: StartExecutionParams): Promise<unknown> {
    this.calls.push(params);
    return {};
  }
}

function envWith(bad: string | undefined, good: number, badIsTier1: boolean) {
  return badIsTier1
    ? { TIER1_WAIT_SECONDS: bad, TIER2_WAIT_SECONDS: String(good) }
    : { TIER1_WAIT_SECONDS: String(good), TIER2_WAIT_SECONDS: bad };
}

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => capture.restore());

describe("Property 8: Tier_Wait validation", () => {
  it("readTierWaits applies valid positive whole numbers exactly", () => {
    fc.assert(
      fc.property(validWait, validWait, (a, b) => {
        const result = readTierWaits({ TIER1_WAIT_SECONDS: String(a), TIER2_WAIT_SECONDS: String(b) });
        expect(result).toEqual({ ok: true, waits: { tier1Seconds: a, tier2Seconds: b } });
      }),
      RUNS,
    );
  });

  it("readTierWaits rejects an invalid wait in either tier and names only the variable", () => {
    fc.assert(
      fc.property(invalidWait, validWait, fc.boolean(), (bad, good, badIsTier1) => {
        const result = readTierWaits(envWith(bad, good, badIsTier1));
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.variable).toBe(badIsTier1 ? "TIER1_WAIT_SECONDS" : "TIER2_WAIT_SECONDS");
        }
      }),
      RUNS,
    );
  });

  it("openIncident with an invalid wait stores nothing, starts nothing and throws", async () => {
    await fc.assert(
      fc.asyncProperty(invalidWait, validWait, fc.boolean(), async (bad, good, badIsTier1) => {
        const table = new MemoryTable();
        const sfn = new CountingSfn();
        const env = envWith(bad, good, badIsTier1);
        await expect(
          openIncident({ store: asyncStore(table), starter: sfn, stateMachineArn: ARN, env }, event),
        ).rejects.toThrow();
        expect(table.scan()).toHaveLength(0);
        expect(sfn.calls).toHaveLength(0);
      }),
      RUNS,
    );
  });

  it("openIncident with valid waits passes exactly those values to the execution", async () => {
    await fc.assert(
      fc.asyncProperty(validWait, validWait, async (a, b) => {
        const table = new MemoryTable();
        const sfn = new CountingSfn();
        const env = { TIER1_WAIT_SECONDS: String(a), TIER2_WAIT_SECONDS: String(b) };
        await openIncident({ store: asyncStore(table), starter: sfn, stateMachineArn: ARN, env }, event);
        expect(sfn.calls).toHaveLength(1);
        expect(JSON.parse(sfn.calls[0]!.input)).toMatchObject({ tier1WaitSeconds: a, tier2WaitSeconds: b });
      }),
      RUNS,
    );
  });
});
