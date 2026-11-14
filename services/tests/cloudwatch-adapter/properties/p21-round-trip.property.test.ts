// Feature: escalation-adapter, Property 21: Adapter output round trips through the stub
// **Validates: Requirements 13.4, 19.6**
// Importing ingest from an adapter test is allowed only in this file.
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createIngestHandler } from "../../../ingest/handler";
import { captureConsole, type ConsoleCapture } from "../../support/console-capture";
import { mappableAlarmEventArb } from "../../support/generators";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";

// Keep the ingest handler's log lines out of the test output.
let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => {
  capture.restore();
});

// Fixed seed: every run replays the same 200 cases, so the suite cannot flake.
const RUNS = { numRuns: 200, seed: 20261121 };

const ingest = createIngestHandler({ accept: async () => {} });

async function call(body: string, isBase64Encoded: boolean) {
  const res = (await ingest({ body, isBase64Encoded } as unknown as APIGatewayProxyEventV2)) as {
    statusCode: number;
    body: string;
  };
  return { statusCode: res.statusCode, parsed: JSON.parse(res.body) as unknown };
}

describe("Feature: escalation-adapter, Property 21: Adapter output round trips through the stub", () => {
  it("serialized mapper output is answered 202 with the same eventId, plain and base64", async () => {
    let mapped = 0;
    await fc.assert(
      fc.asyncProperty(mappableAlarmEventArb, async (cw) => {
        const out = toIncidentEvent(cw);
        if ("skip" in out) return;
        mapped++;

        const json = JSON.stringify(out);
        expect(JSON.parse(json)).toEqual(out);

        const plain = await call(json, false);
        expect(plain.statusCode).toBe(202);
        expect(plain.parsed).toEqual({ accepted: true, eventId: out.eventId });

        const b64 = await call(Buffer.from(json, "utf8").toString("base64"), true);
        expect(b64.statusCode).toBe(202);
        expect(b64.parsed).toEqual({ accepted: true, eventId: out.eventId });
      }),
      RUNS,
    );
    expect(mapped).toBeGreaterThan(0);
  });
});
