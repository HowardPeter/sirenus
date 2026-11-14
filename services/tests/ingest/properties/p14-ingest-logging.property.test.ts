// Feature: escalation-adapter, Property 14: Ingest logs one safe line
// **Validates: Requirements 14.1, 14.2, 14.3, 14.6, 14.8, 20.5**
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IncidentEventV0 } from "../../../../contracts/incident-event/v0/types";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";
import { captureConsole, type ConsoleCapture } from "../../support/console-capture";
import { mappableAlarmEventArb } from "../../support/generators";
import { createIngestHandler } from "../../../ingest/handler";

const NUM_RUNS = 200;
const SEED = 1414;
const SUMMARY_MARK = "ZQSUMMARYMARK";
const DETAILS_MARK = "ZQDETAILSMARK";
const BODY_MARK = "ZQBODYMARK";

const ev = (body: string): APIGatewayProxyEventV2 =>
  ({ body, isBase64Encoded: false }) as unknown as APIGatewayProxyEventV2;

let capture: ConsoleCapture;
beforeEach(() => {
  capture = captureConsole();
});
afterEach(() => {
  capture.restore();
});

/** Valid events (open and resolve) whose summary and details carry marker strings. */
const markedEventArb: fc.Arbitrary<Record<string, unknown>> = mappableAlarmEventArb
  .map((e) => toIncidentEvent(e) as unknown as Record<string, unknown>)
  .filter((o) => !("skip" in o))
  .map((o) => ({
    ...o,
    summary: `${SUMMARY_MARK} alarm`,
    details: { note: DETAILS_MARK },
  }));

/** Invalid bodies: valid shape plus an unknown field or a missing field, with markers in the content. */
const invalidBodyArb: fc.Arbitrary<string> = fc
  .tuple(markedEventArb, fc.constantFrom("extra", "deleteEventId", "badAction", "notObject"))
  .map(([e, kind]) => {
    if (kind === "extra") return JSON.stringify({ ...e, [BODY_MARK]: BODY_MARK });
    if (kind === "deleteEventId") {
      const { eventId: _drop, ...rest } = e;
      return JSON.stringify({ ...rest, extra: BODY_MARK });
    }
    if (kind === "badAction") return JSON.stringify({ ...e, action: BODY_MARK });
    return JSON.stringify([BODY_MARK, e]);
  });

describe("Feature: escalation-adapter, Property 14: Ingest logs one safe line", () => {
  it("accepted event: one log line after accept resolves, exact keys, no summary or details", async () => {
    await fc.assert(
      fc.asyncProperty(markedEventArb, async (input) => {
        capture.clear();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
          release = resolve;
        });
        const handler = createIngestHandler({
          accept: async (_e: IncidentEventV0) => {
            await gate;
          },
        });

        const pending = handler(ev(JSON.stringify(input)));
        // Let the handler run up to the awaiting accept.
        for (let i = 0; i < 5; i++) await Promise.resolve();
        expect(capture.lines()).toHaveLength(0);

        release();
        const res = await pending;
        expect(res.statusCode).toBe(202);

        const lines = capture.lines();
        expect(lines).toHaveLength(1);
        const line = lines[0]!;
        expect(line.method).toBe("log");
        expect(line.parsed?.["msg"]).toBe("incident_event_received");

        const expectedKeys =
          input["action"] === "open"
            ? ["msg", "eventId", "action", "dedupKey", "level"]
            : ["msg", "eventId", "action", "dedupKey"];
        expect(Object.keys(line.parsed!).sort()).toEqual([...expectedKeys].sort());
        expect(line.parsed).toMatchObject({
          eventId: input["eventId"],
          action: input["action"],
          dedupKey: input["dedupKey"],
        });
        if (input["action"] === "open") expect(line.parsed!["level"]).toBe(input["level"]);
        else expect(line.parsed).not.toHaveProperty("level");

        expect(line.raw).not.toContain(SUMMARY_MARK);
        expect(line.raw).not.toContain(DETAILS_MARK);
        expect(line.raw).not.toContain("summary");
        expect(line.raw).not.toContain("details");
      }),
      { numRuns: NUM_RUNS, seed: SEED },
    );
  });

  it("generator covers both open and resolve", () => {
    const samples = fc.sample(markedEventArb, { numRuns: NUM_RUNS, seed: SEED });
    const actions = new Set(samples.map((s) => s["action"]));
    expect(actions).toEqual(new Set(["open", "resolve"]));
  });

  it("rejected body: one warn incident_event_invalid with count, no body content, no received line", async () => {
    await fc.assert(
      fc.asyncProperty(invalidBodyArb, async (body) => {
        capture.clear();
        const handler = createIngestHandler({ accept: async () => {} });
        const res = await handler(ev(body));
        expect(res.statusCode).toBe(400);

        expect(capture.byMsg("incident_event_received")).toHaveLength(0);
        const lines = capture.lines();
        expect(lines).toHaveLength(1);
        const line = lines[0]!;
        expect(line.method).toBe("warn");
        expect(line.parsed?.["msg"]).toBe("incident_event_invalid");
        const count = line.parsed!["errorCount"];
        expect(typeof count).toBe("number");
        expect(count as number).toBeGreaterThan(0);

        for (const mark of [SUMMARY_MARK, DETAILS_MARK, BODY_MARK]) {
          expect(line.raw).not.toContain(mark);
        }
      }),
      { numRuns: NUM_RUNS, seed: SEED },
    );
  });
});
