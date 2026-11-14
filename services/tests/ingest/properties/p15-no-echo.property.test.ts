// Feature: escalation-adapter, Property 15: 400 responses never echo the request
// **Validates: Requirements 13.9**
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentEventV0 } from "../../../../contracts/incident-event/v0/types";
import { SAFE_PARAM_KEYS } from "../../../shared/validator";
import { captureConsole, type ConsoleCapture } from "../../support/console-capture";
import { createIngestHandler } from "../../../ingest/handler";

const NUM_RUNS = 200;
const SEED = 1515;

const ev = (body: string): APIGatewayProxyEventV2 =>
  ({ body, isBase64Encoded: false }) as unknown as APIGatewayProxyEventV2;

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => {
  capture.restore();
});

const BASE = {
  schemaVersion: "0",
  eventId: "6a7e8d4f-3b1c-4e2a-9f0d-1c2b3a4d5e6f",
  action: "open",
  level: 2,
  dedupKey: "arn:aws:cloudwatch:us-east-1:111122223333:alarm:example",
  source: { kind: "cloudwatch-alarm", ref: "arn:aws:cloudwatch:us-east-1:111122223333:alarm:example" },
  summary: "Burning its error budget.",
  occurredAt: "2026-11-03T08:15:30.123Z",
  details: { alarmName: "example" },
} as const;

const positionsArb = fc.record({
  summary: fc.boolean(),
  sourceKind: fc.boolean(),
  sourceRef: fc.boolean(),
  sourceExtra: fc.boolean(),
  level: fc.boolean(),
  eventId: fc.boolean(),
  action: fc.boolean(),
  topExtra: fc.boolean(),
  noise: fc.string({ maxLength: 8 }),
});

let counter = 0;

describe("Feature: escalation-adapter, Property 15: 400 responses never echo the request", () => {
  it("serialized 400 never contains a sentinel; params keys are all allow-listed", async () => {
    await fc.assert(
      fc.asyncProperty(positionsArb, async (p) => {
        const id = `${SEED}_${counter++}`;
        const s = (label: string): string => `SNTL_${label}_${id}_ZQX`;
        const sentinels: string[] = [];
        const mk = (label: string): string => {
          const v = s(label);
          sentinels.push(v);
          return v;
        };

        const source: Record<string, unknown> = { ...BASE.source };
        if (p.sourceKind) source["kind"] = mk("kind");
        if (p.sourceRef) source["ref"] = mk("ref");
        if (p.sourceExtra) source[mk("srcprop")] = mk("srcval");

        const body: Record<string, unknown> = { ...BASE, source, details: { ...BASE.details } };
        if (p.summary) body["summary"] = mk("summary");
        if (p.level) body["level"] = mk("level");
        if (p.eventId) body["eventId"] = mk("eventid");
        if (p.action) body["action"] = mk("action");
        // Always include an unknown property so the body is invalid whatever else is chosen.
        body[mk("unknownprop")] = mk("unknownval");
        if (p.topExtra) body[`${mk("extra")}${p.noise}`] = { nested: mk("nested") };

        const accept = vi.fn(async (_e: IncidentEventV0): Promise<void> => {});
        const handler = createIngestHandler({ accept });
        const res = await handler(ev(JSON.stringify(body)));

        expect(res.statusCode).toBe(400);
        expect(accept).not.toHaveBeenCalled();
        const text = res.body as string;
        for (const sentinel of sentinels) expect(text).not.toContain(sentinel);
        expect(text).not.toContain("SNTL_");

        const parsed = JSON.parse(text) as { errors: { params?: Record<string, unknown> }[] };
        for (const err of parsed.errors) {
          for (const key of Object.keys(err.params ?? {})) {
            expect(SAFE_PARAM_KEYS.has(key)).toBe(true);
          }
        }
        capture.restore();
        capture = captureConsole();
      }),
      { numRuns: NUM_RUNS, seed: SEED },
    );
  });
});
