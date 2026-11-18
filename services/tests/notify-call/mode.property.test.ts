import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { incidentKey, rosterEntryKey } from "../../engine/table";
import { notifyCall, parseCallMode, type NotifyCallDeps } from "../../notify-call/handler";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { createFakeConnect } from "../support/fake-connect";
import { createFakeSsm } from "../support/fake-ssm";
import { MemoryTable } from "../support/memory-table";

// Feature: voice-operator, Property 1: Only exact `stub` or `real` selects a mode; anything else runs as stub with one warning
// Validates: Requirements 1.1, 1.2, 1.3

const NUM_RUNS = 100;
const ID = "inc-1";
const PREFIX = "/sirenus/dev";

/** Raw values that are not exactly `stub` or `real`: missing, empty, near misses and arbitrary text. */
const invalidRaw = fc.oneof(
  fc.constant(undefined),
  fc.constant(""),
  fc.constantFrom("STUB", "Real", " stub", "real ", "stub\n", "reall", "stubs", "true", "0"),
  fc.string().filter((s) => s !== "stub" && s !== "real"),
);

let logs: ConsoleCapture;
beforeEach(() => {
  logs = captureConsole();
});
afterEach(() => logs.restore());

function setup(callMode: string | undefined) {
  const table = new MemoryTable();
  table.put({
    ...incidentKey(ID),
    status: "open",
    seqCounter: 1,
    level: 2,
    tierStage: "tier1",
    started: true,
    summary: "Error budget burning fast",
    occurredAt: new Date().toISOString(),
  });
  table.put({
    ...rosterEntryKey(1),
    name: "Ada",
    role: "primary",
    tier: 1,
    phoneParameterName: `${PREFIX}/oncall/tier1`,
  });
  const ssm = createFakeSsm();
  const connect = createFakeConnect();
  const env: Record<string, string | undefined> = { SSM_PREFIX: PREFIX };
  if (callMode !== undefined) env["CALL_MODE"] = callMode;
  const deps: NotifyCallDeps = {
    store: asyncStore(table),
    failures: { async sendTaskFailure() {} },
    timeline: { sleep: async () => {} },
    env,
    real: { ssm, connect: { startOutboundVoiceContact: (input) => connect.startOutboundVoiceContact({ ...input }) } },
  };
  return { deps, ssm, connect };
}

const run = (deps: NotifyCallDeps) => notifyCall(deps, { incidentId: ID, tier: 1, taskToken: "TOKEN" });

describe("Property 1: mode selection", () => {
  it("parseCallMode returns the mode for exact `stub` and `real`, with no warning", () => {
    fc.assert(
      fc.property(fc.constantFrom("stub" as const, "real" as const), (raw) => {
        logs.clear();
        expect(parseCallMode(raw)).toBe(raw);
        expect(logs.lines()).toHaveLength(0);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("any other value gives stub and exactly one call_mode_invalid warning that never holds the value", () => {
    fc.assert(
      fc.property(invalidRaw, (raw) => {
        logs.clear();
        expect(parseCallMode(raw)).toBe("stub");
        const warnings = logs.byMsg("call_mode_invalid");
        expect(warnings).toHaveLength(1);
        expect(logs.lines()).toHaveLength(1);
        expect(warnings[0]?.method).toBe("warn");
        expect(warnings[0]?.parsed?.["configured"]).toBe(raw === undefined || raw === "" ? "missing" : "unknown");
        // Only these two fields: the configured value is never logged.
        expect(Object.keys(warnings[0]?.parsed ?? {})).toEqual(["msg", "configured"]);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("the step with any other value runs as stub: one warning, no SSM and no Connect call", async () => {
    await fc.assert(
      fc.asyncProperty(invalidRaw, async (raw) => {
        logs.clear();
        const { deps, ssm, connect } = setup(raw);
        const result = await run(deps);
        expect(result).toMatchObject({ status: "requested" });
        expect(logs.byMsg("call_mode_invalid")).toHaveLength(1);
        expect(logs.byMsg("call_requested_stub")).toHaveLength(1);
        expect(ssm.calls).toHaveLength(0);
        expect(connect.requests).toHaveLength(0);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("the step with exact `stub` makes no SSM or Connect call and logs no warning", async () => {
    const { deps, ssm, connect } = setup("stub");
    expect(await run(deps)).toMatchObject({ status: "requested" });
    expect(logs.byMsg("call_mode_invalid")).toHaveLength(0);
    expect(ssm.calls).toHaveLength(0);
    expect(connect.requests).toHaveLength(0);
  });

  it("the step with exact `real` takes the real fork (reads SSM) and logs no mode warning", async () => {
    const { deps, ssm } = setup("real");
    await run(deps);
    expect(logs.byMsg("call_mode_invalid")).toHaveLength(0);
    expect(ssm.calls.length).toBeGreaterThan(0);
  });
});
