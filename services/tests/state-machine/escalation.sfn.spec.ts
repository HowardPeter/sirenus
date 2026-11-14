// Step Functions TestState tests for the escalation ASL (requirements 4.1, 4.3, 4.4, 8.4, 9.1).
// Run with `npm run test:sfn`; `npm test` does not pick this file up. It needs AWS credentials
// and a region, and fails loudly without them. Task results are mocked, so no Lambda is invoked.
// TESTSTATE_ROLE_ARN is passed as the role when set (only needed for unmocked states).
import { readFileSync } from "node:fs";
import { SFNClient, TestStateCommand } from "@aws-sdk/client-sfn";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { beforeAll, describe, expect, it } from "vitest";

const region = process.env["AWS_REGION"] ?? process.env["AWS_DEFAULT_REGION"];
const roleArn = process.env["TESTSTATE_ROLE_ARN"];
const client = new SFNClient({ region });

beforeAll(async () => {
  if (!region) {
    throw new Error("test:sfn needs AWS_REGION (or AWS_DEFAULT_REGION). Refusing to skip.");
  }
  try {
    await defaultProvider()();
  } catch (e) {
    throw new Error(`test:sfn needs AWS credentials (profile or OIDC env). Refusing to skip: ${String(e)}`);
  }
});

const ACCOUNT = "000000000000";
const fn = (name: string) => `arn:aws:lambda:us-east-1:${ACCOUNT}:function:dummy-${name}`;
const definitionText = readFileSync(new URL("../../state-machine/escalation.asl.json", import.meta.url), "utf8")
  .replaceAll("${NotifyLightFunctionArn}", fn("notify-light"))
  .replaceAll("${NotifyCallFunctionArn}", fn("notify-call"))
  .replaceAll("${MarkWaitEndedFunctionArn}", fn("mark-wait-ended"));

interface Machine {
  StartAt: string;
  States: Record<string, { Branches?: { StartAt: string; States: Record<string, unknown> }[] }>;
}
const machine = JSON.parse(definitionText) as Machine;

/** A call branch (tier 1 or 2) as its own machine, so its Catch can be tested. */
function branchMachine(tierState: "Tier1" | "Tier2", startAt: string): string {
  const branch = machine.States[tierState]!.Branches!.find((b) => b.StartAt === startAt)!;
  return JSON.stringify({ StartAt: branch.StartAt, States: branch.States });
}

const INCIDENT = "inc-test-1";
const WAIT_SECONDS = 1; // short wait taken from input (9.1)
const input = { incidentId: INCIDENT, tier1WaitSeconds: WAIT_SECONDS, tier2WaitSeconds: WAIT_SECONDS };

type Json = Record<string, unknown>;
interface Step {
  status: string | undefined;
  nextState: string | undefined;
  output: Json;
  error: string | undefined;
}
interface Mock {
  result?: unknown;
  errorOutput?: { error: string; cause: string };
  errorCausedByState?: string;
  /** Opt-in override of the default PRESENT validation for a Task result mock. */
  validation?: "NONE";
}

interface AslState {
  Type?: string;
  Resource?: string;
  Branches?: { States: Record<string, AslState> }[];
}

/** Finds a state by name in a States map, looking inside Parallel branches too. */
function findState(states: Record<string, AslState>, name: string): AslState | undefined {
  if (states[name]) return states[name];
  for (const s of Object.values(states)) {
    for (const b of s.Branches ?? []) {
      const found = findState(b.States, name);
      if (found) return found;
    }
  }
  return undefined;
}

function findStateByName(definition: string, stateName: string): AslState | undefined {
  return findState((JSON.parse(definition) as { States: Record<string, AslState> }).States, stateName);
}

/** TestState accepts a Task context object only for .waitForTaskToken (or .sync) Task states. */
function isWaitForTaskToken(definition: string, stateName: string): boolean {
  const state = findStateByName(definition, stateName);
  return state?.Type === "Task" && (state.Resource?.endsWith(".waitForTaskToken") ?? false);
}

/** Runs one state of a definition with a mocked result or error. */
async function step(definition: string, stateName: string, stateInput: Json, mock?: Mock): Promise<Step> {
  const out = await client.send(
    new TestStateCommand({
      definition,
      stateName,
      ...(roleArn ? { roleArn } : {}),
      input: JSON.stringify(stateInput),
      inspectionLevel: "DEBUG",
      ...(isWaitForTaskToken(definition, stateName)
        ? { context: JSON.stringify({ Task: { Token: "test-token" } }) }
        : {}),
      ...(mock
        ? {
            mock: {
              // Only Task states have a service response shape to validate (not Parallel, Map or Pass).
              ...(mock.result !== undefined && findStateByName(definition, stateName)?.Type === "Task"
                ? { fieldValidationMode: mock.validation ?? ("PRESENT" as const) }
                : {}),
              ...(mock.result !== undefined ? { result: JSON.stringify(mock.result) } : {}),
              ...(mock.errorOutput ? { errorOutput: mock.errorOutput } : {}),
            },
            ...(mock.errorCausedByState
              ? { stateConfiguration: { errorCausedByState: mock.errorCausedByState } }
              : {}),
          }
        : {}),
    }),
  );
  return {
    status: out.status,
    nextState: out.nextState || undefined,
    output: out.output ? (JSON.parse(out.output) as Json) : {},
    error: out.error,
  };
}

const whole = (name: string, stateInput: Json, mock?: Mock) => step(definitionText, name, stateInput, mock);
/** Parallel output: one element per branch, light then call. Tier Parallels use ResultPath null, so it is discarded. */
const branches = (call: unknown) => [{}, call];

/** Runs a tier's Parallel then its guard, returning the guard step. */
async function tier(n: 1 | 2, stateInput: Json, call: unknown, guard: "acked" | "escalate") {
  const parallel = await whole(`Tier${n}`, stateInput, { result: branches(call) });
  expect(parallel.status).toBe("SUCCEEDED");
  expect(parallel.nextState).toBe(`Tier${n}WaitEnded`);
  expect(parallel.output).toMatchObject({ incidentId: INCIDENT });
  const ended = await whole(`Tier${n}WaitEnded`, parallel.output, {
    result: { StatusCode: 200, ExecutedVersion: "$LATEST", Payload: guard },
    // TestState requires Payload to be a string under PRESENT but doesn't parse it the way the real lambda:invoke integration does. NONE lets us mock the parsed value that ResultSelector really receives.
    validation: "NONE",
  });
  expect(ended.output["guard"]).toEqual({ result: guard });
  return ended;
}

describe("escalation ASL via TestState", () => {
  it("ack at tier 1: the call task succeeds, the guard says acked, the run ends (4.1)", async () => {
    const ack = { ack: "phone" };
    const ended = await tier(1, input, ack, "acked");
    expect(ended.nextState).toBe("Tier1Outcome");
    const outcome = await whole("Tier1Outcome", ended.output);
    expect(outcome.nextState).toBe("Done");
    expect((await whole("Done", outcome.output)).status).toBe("SUCCEEDED");
  });

  it("ack at tier 2: tier 1 escalates, tier 2 is acked, the run ends (4.3)", async () => {
    const t1 = await tier(1, input, { cause: "timeout" }, "escalate");
    const outcome = await whole("Tier1Outcome", t1.output);
    expect(outcome.nextState).toBe("Tier2");
    const t2 = await tier(2, outcome.output, { ack: "phone" }, "acked");
    expect(t2.nextState).toBe("Done");
  });

  it("no ack: both waits time out, both guards say escalate, the run ends (4.3, 4.4)", async () => {
    for (const n of [1, 2] as const) {
      const call = await step(branchMachine(`Tier${n}`, `Tier${n}Call`), `Tier${n}Call`, input, {
        errorOutput: { error: "States.Timeout", cause: "wait elapsed" },
      });
      expect(call.status).toBe("CAUGHT_ERROR");
      expect(call.nextState).toBe(`Tier${n}CallWaitEnded`);
    }
    const t1 = await tier(1, input, input, "escalate");
    const outcome = await whole("Tier1Outcome", t1.output);
    expect(outcome.nextState).toBe("Tier2");
    const t2 = await tier(2, outcome.output, input, "escalate");
    expect(t2.nextState).toBe("Done");
  });

  it("short wait from input: tier1WaitSeconds is accepted and a timeout is still caught (9.1)", async () => {
    const short = { ...input, tier1WaitSeconds: 1 };
    const call = await step(branchMachine("Tier1", "Tier1Call"), "Tier1Call", short, {
      errorOutput: { error: "States.Timeout", cause: "wait elapsed" },
    });
    expect(call.nextState).toBe("Tier1CallWaitEnded");
    const passed = await step(branchMachine("Tier1", "Tier1Call"), "Tier1Call", short, { result: { ack: "web" } });
    expect(passed.status).toBe("SUCCEEDED");
  });

  it("named error NoRosterEntry is caught in the call branch and reaches the guard (8.4)", async () => {
    const call = await step(branchMachine("Tier1", "Tier1Call"), "Tier1Call", input, {
      errorOutput: { error: "NoRosterEntry", cause: "no roster entry for tier 1" },
    });
    expect(call.status).toBe("CAUGHT_ERROR");
    expect(call.nextState).toBe("Tier1CallWaitEnded");
    const t1 = await tier(1, input, input, "escalate");
    expect(t1.nextState).toBe("Tier1Outcome");
  });

  it("a light failure is caught inside its branch, so the call branch keeps waiting (4.1)", async () => {
    for (const n of [1, 2] as const) {
      const light = await step(branchMachine(`Tier${n}`, `Tier${n}Light`), `Tier${n}Light`, input, {
        errorOutput: { error: "LightFailed", cause: "light step failed" },
      });
      expect(light.status).toBe("CAUGHT_ERROR");
      expect(light.nextState).toBe(`Tier${n}LightFailed`);
    }
  });

  it("any other Parallel failure is caught and routed to the guard with the error kept at $.error (4.1)", async () => {
    const failed = await whole("Tier1", input, {
      errorOutput: { error: "States.Runtime", cause: "branch failed" },
      errorCausedByState: "Tier1Call",
    });
    expect(failed.status).toBe("CAUGHT_ERROR");
    expect(failed.nextState).toBe("Tier1WaitEnded");
    expect(failed.output).toMatchObject({ incidentId: INCIDENT, error: { Error: "States.Runtime" } });
  });
});
