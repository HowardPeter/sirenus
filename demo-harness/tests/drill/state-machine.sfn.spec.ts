// Step Functions TestState tests for the drill ASL (requirements 3.1, 3.2, 6.9).
// Run with `npm run test:sfn`; `npm test` does not pick this file up. It needs AWS credentials
// and a region, and fails loudly without them. Task results are mocked, so no Lambda is invoked.
import { readFileSync } from "node:fs";
import { SFNClient, TestStateCommand } from "@aws-sdk/client-sfn";
import { beforeAll, describe, expect, it } from "vitest";

const region = process.env["AWS_REGION"] ?? process.env["AWS_DEFAULT_REGION"];
const roleArn = process.env["TESTSTATE_ROLE_ARN"];
const client = new SFNClient({ region });

beforeAll(async () => {
  if (!region) throw new Error("test:sfn needs AWS_REGION (or AWS_DEFAULT_REGION). Refusing to skip.");
  try {
    await client.config.credentials();
  } catch (e) {
    throw new Error(`test:sfn needs AWS credentials (profile or OIDC env). Refusing to skip: ${String(e)}`);
  }
});

const WORKER = "arn:aws:lambda:us-east-1:000000000000:function:dummy-drill-worker";
const definition = readFileSync(new URL("../../drill/state-machine.asl.json", import.meta.url), "utf8").replaceAll(
  "${drill_worker_arn}",
  WORKER,
);

type Json = Record<string, any>;
interface Mock {
  result?: unknown;
  errorOutput?: { error: string; cause: string };
}

async function step(stateName: string, input: Json, mock?: Mock) {
  const out = await client.send(
    new TestStateCommand({
      definition,
      stateName,
      ...(roleArn ? { roleArn } : {}),
      input: JSON.stringify(input),
      inspectionLevel: "DEBUG",
      ...(mock
        ? {
            mock: {
              // NONE: TestState wants Payload as a string under PRESENT, but ResultSelector sees the parsed value.
              ...(mock.result !== undefined ? { result: JSON.stringify(mock.result), fieldValidationMode: "NONE" as const } : {}),
              ...(mock.errorOutput ? { errorOutput: mock.errorOutput } : {}),
            },
          }
        : {}),
    }),
  );
  return {
    status: out.status,
    nextState: out.nextState || undefined,
    output: out.output ? (JSON.parse(out.output) as Json) : {},
    afterParameters: out.inspectionData?.afterParameters ? (JSON.parse(out.inspectionData.afterParameters) as Json) : {},
  };
}

const lambdaResult = (phase: string, settled?: boolean) => ({
  StatusCode: 200,
  ExecutedVersion: "$LATEST",
  Payload: settled === undefined ? { phase } : { phase, settled },
});

describe("drill ASL via TestState", () => {
  it("Begin -> WaitFirst (3 s) -> Tick (3.1, 3.2)", async () => {
    const begin = await step("Begin", { runId: "run-1" }, { result: lambdaResult("warming") });
    expect(begin.status).toBe("SUCCEEDED");
    expect(begin.nextState).toBe("WaitFirst");
    expect(begin.output).toMatchObject({ runId: "run-1", worker: { phase: "warming" } });

    const wait = await step("WaitFirst", begin.output);
    expect(wait.status).toBe("SUCCEEDED");
    expect(wait.nextState).toBe("Tick");

    const tick = await step("Tick", wait.output, { result: lambdaResult("injecting") });
    expect(tick.status).toBe("SUCCEEDED");
    expect(tick.nextState).toBe("Route");
    expect(tick.output.worker).toEqual({ phase: "injecting" });
  });

  it.each([
    ["done", "WaitSettle"],
    ["recovering", "WaitShort"],
    ["injecting", "WaitTick"],
    ["warming", "WaitTick"],
  ])("Route sends phase %s to %s", async (phase, next) => {
    const route = await step("Route", { runId: "run-1", worker: { phase } });
    expect(route.status).toBe("SUCCEEDED");
    expect(route.nextState).toBe(next);
  });

  it("WaitSettle -> Settle (payload op settle) -> IsSettled loops until settled", async () => {
    const wait = await step("WaitSettle", { runId: "run-1", worker: { phase: "done" } });
    expect(wait.nextState).toBe("Settle");

    const waiting = await step("Settle", wait.output, { result: lambdaResult("done", false) });
    expect(waiting.afterParameters.Payload).toEqual({ op: "settle", runId: "run-1" });
    expect(waiting.nextState).toBe("IsSettled");
    expect(waiting.output.worker).toEqual({ phase: "done", settled: false });
    expect((await step("IsSettled", waiting.output)).nextState).toBe("WaitSettle");

    const settled = await step("Settle", wait.output, { result: lambdaResult("done", true) });
    expect((await step("IsSettled", settled.output)).nextState).toBe("Finished");
  });

  it("a Settle error is caught into Cleanup", async () => {
    const out = await step("Settle", { runId: "run-1" }, { errorOutput: { error: "Boom", cause: "x" } });
    expect(out.status).toBe("CAUGHT_ERROR");
    expect(out.nextState).toBe("Cleanup");
  });

  it("a Tick error is caught into Cleanup, whose payload carries the error name (6.9)", async () => {
    const tick = await step("Tick", { runId: "run-1" }, {
      errorOutput: { error: "FaultStartDenied", cause: "AccessDeniedException: not authorized" },
    });
    expect(tick.status).toBe("CAUGHT_ERROR");
    expect(tick.nextState).toBe("Cleanup");
    expect(tick.output.error).toMatchObject({ Error: "FaultStartDenied" });

    const cleanup = await step("Cleanup", tick.output, { result: lambdaResult("done") });
    expect(cleanup.afterParameters.Payload).toEqual({ op: "cleanup", runId: "run-1", error: "FaultStartDenied" });
    expect(cleanup.nextState).toBe("RunFailed");
  });
});
