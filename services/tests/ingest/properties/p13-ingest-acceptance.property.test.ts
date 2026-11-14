// Feature: escalation-adapter, Property 13: Ingest accepts exactly the valid events
// **Validates: Requirements 13.1, 13.3, 13.8, 13.10**
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentEventV0 } from "../../../../contracts/incident-event/v0/types";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";
import { validateIncidentEvent } from "../../../shared/validator";
import { captureConsole, type ConsoleCapture } from "../../support/console-capture";
import { readValidExamples } from "../../support/contract-examples";
import { mappableAlarmEventArb } from "../../support/generators";
import { createIngestHandler } from "../../../ingest/handler";

const NUM_RUNS = 200;
const SEED = 1313;
const ERROR_KEYS = ["instancePath", "keyword", "message", "params"];

const ev = (body: string): APIGatewayProxyEventV2 =>
  ({ body, isBase64Encoded: false }) as unknown as APIGatewayProxyEventV2;

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => {
  capture.restore();
});

/** Events produced by the mapper generators (skips dropped). */
const mappedEventArb: fc.Arbitrary<Record<string, unknown>> = mappableAlarmEventArb
  .map((e) => toIncidentEvent(e) as unknown as Record<string, unknown>)
  .filter((o) => !("skip" in o));

/** A valid event with one small change, which may or may not keep it valid. */
const mutatedEventArb: fc.Arbitrary<unknown> = fc
  .tuple(
    mappedEventArb,
    fc.constantFrom("delete", "extra", "level", "action", "summary", "version"),
    fc.constantFrom("eventId", "action", "dedupKey", "source", "summary", "occurredAt", "schemaVersion", "level"),
    fc.jsonValue(),
  )
  .map(([base, kind, key, junk]) => {
    const e: Record<string, unknown> = { ...base };
    if (kind === "delete") delete e[key];
    else if (kind === "extra") e["unexpectedField"] = junk;
    else if (kind === "level") e["level"] = junk;
    else if (kind === "action") e["action"] = junk;
    else if (kind === "summary") e["summary"] = junk;
    else e["schemaVersion"] = junk;
    return e;
  });

const inputArb: fc.Arbitrary<unknown> = fc.oneof(
  { weight: 3, arbitrary: mappedEventArb },
  { weight: 3, arbitrary: mutatedEventArb },
  { weight: 1, arbitrary: fc.jsonValue() },
);

function setup() {
  const accept = vi.fn(async (_e: IncidentEventV0): Promise<void> => {});
  return { accept, handler: createIngestHandler({ accept }) };
}

function checkJsonHeader(res: APIGatewayProxyStructuredResultV2): void {
  expect(res.headers).toMatchObject({ "content-type": "application/json" });
}

describe("Feature: escalation-adapter, Property 13: Ingest accepts exactly the valid events", () => {
  it("202 with eventId iff the validator accepts; 400 otherwise; accept untouched on 400", async () => {
    await fc.assert(
      fc.asyncProperty(inputArb, async (input) => {
        const { handler, accept } = setup();
        const res = await handler(ev(JSON.stringify(input)));
        const verdict = validateIncidentEvent(input);
        checkJsonHeader(res);
        const body = JSON.parse(res.body as string) as Record<string, unknown>;
        if (verdict.ok) {
          expect(res.statusCode).toBe(202);
          expect(body).toEqual({ accepted: true, eventId: verdict.event.eventId });
          expect(accept).toHaveBeenCalledTimes(1);
        } else {
          expect(res.statusCode).toBe(400);
          expect(body["accepted"]).toBe(false);
          const errors = body["errors"] as Record<string, unknown>[];
          expect(Array.isArray(errors)).toBe(true);
          expect(errors.length).toBeGreaterThan(0);
          expect(errors.length).toBeLessThanOrEqual(50);
          for (const err of errors) {
            for (const k of ERROR_KEYS) expect(err).toHaveProperty(k);
          }
          expect(accept).not.toHaveBeenCalled();
        }
        capture.restore();
        capture = captureConsole();
      }),
      { numRuns: NUM_RUNS, seed: SEED },
    );
  });

  it("generators exercise both outcomes", async () => {
    const samples = fc.sample(inputArb, { numRuns: NUM_RUNS, seed: SEED });
    const oks = samples.filter((s) => validateIncidentEvent(s).ok).length;
    expect(oks).toBeGreaterThan(0);
    expect(oks).toBeLessThan(samples.length);
  });

  it("every valid contract example gets 202 with its eventId", async () => {
    const examples = readValidExamples();
    expect(examples.length).toBeGreaterThan(0);
    for (const example of examples) {
      const { handler, accept } = setup();
      const res = await handler(ev(example.text));
      checkJsonHeader(res);
      expect(res.statusCode).toBe(202);
      expect(JSON.parse(res.body as string)).toEqual({
        accepted: true,
        eventId: (example.value as { eventId: string }).eventId,
      });
      expect(accept).toHaveBeenCalledTimes(1);
    }
  });
});
