// Feature: escalation-adapter, Property 17: Attempts are bounded and end in one terminal line
// **Validates: Requirements 12.1, 12.2, 12.3, 12.4, 12.5, 12.6, 12.7, 12.8, 12.10**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { validateIncidentEvent } from "../../../shared/validator.js";
import { captureConsole, type ConsoleCapture } from "../../support/console-capture.js";
import { createHandler } from "../../../cloudwatch-adapter/handler.js";
import { createSender, type FetchLike } from "../../../cloudwatch-adapter/sender.js";
import type { Signer } from "../../../cloudwatch-adapter/signer.js";

const RUNS = 200;
const SEED = 20261117;
const URL_TEXT = "https://abc123.execute-api.us-east-1.amazonaws.com/ingest";

type Outcome =
  | { kind: "status"; status: number }
  | { kind: "network" }
  | { kind: "timeout" }
  | { kind: "signing" };

type Verdict = "success" | "permanent" | "retryable";

function verdictOf(o: Outcome): Verdict {
  if (o.kind !== "status") return "retryable";
  const s = o.status;
  if (s >= 200 && s <= 299) return "success";
  if (s === 400 || s === 413) return "permanent";
  if (s >= 401 && s <= 599) return "retryable";
  return "permanent"; // 1xx and 3xx
}

const otherClientErrors = fc.oneof(
  fc.integer({ min: 401, max: 412 }),
  fc.integer({ min: 414, max: 499 }),
);

const outcomeArb: fc.Arbitrary<Outcome> = fc.oneof(
  fc.integer({ min: 200, max: 299 }).map((status) => ({ kind: "status" as const, status })),
  fc.constantFrom(400, 413).map((status) => ({ kind: "status" as const, status })),
  otherClientErrors.map((status) => ({ kind: "status" as const, status })),
  fc.integer({ min: 500, max: 599 }).map((status) => ({ kind: "status" as const, status })),
  fc
    .oneof(fc.integer({ min: 100, max: 199 }), fc.integer({ min: 300, max: 399 }))
    .map((status) => ({ kind: "status" as const, status })),
  fc.constant({ kind: "network" as const }),
  fc.constant({ kind: "timeout" as const }),
  fc.constant({ kind: "signing" as const }),
);

const scriptArb = fc.array(outcomeArb, { minLength: 2, maxLength: 2 });

const alarmNameArb = fc.stringMatching(/^[a-z0-9-]{1,30}$/);

function cwEvent(alarmName: string, id: string) {
  const arn = `arn:aws:cloudwatch:us-east-1:123456789012:alarm:${alarmName}`;
  return {
    version: "0",
    id,
    "detail-type": "CloudWatch Alarm State Change",
    source: "aws.cloudwatch",
    time: "2026-11-08T10:00:05Z",
    region: "us-east-1",
    resources: [arn],
    detail: {
      alarmName,
      state: {
        value: "ALARM",
        reason: "Threshold crossed",
        timestamp: "2026-11-08T10:00:00.000+0000",
      },
      previousState: { value: "OK" },
      configuration: { description: "Burn rate is high" },
    },
  };
}

function build(script: Outcome[]) {
  const signerBodies: string[] = [];
  const fetchBodies: string[] = [];
  let signerCalls = 0;
  let fetchCalls = 0;
  const signer: Signer = async (req) => {
    const outcome = script[signerCalls];
    signerCalls += 1;
    signerBodies.push(req.body);
    if (outcome === undefined) throw new Error("unexpected signer call");
    if (outcome.kind === "signing") throw new Error("no credentials");
    return { authorization: `sig-${signerCalls}` };
  };
  const fetchImpl: FetchLike = async (_url, init) => {
    const outcome = script[signerCalls - 1];
    fetchCalls += 1;
    fetchBodies.push(init.body);
    if (outcome === undefined) throw new Error("unexpected fetch");
    if (outcome.kind === "network") throw new Error("socket hang up");
    if (outcome.kind === "timeout") {
      const err = new Error("timed out");
      err.name = "TimeoutError";
      throw err;
    }
    if (outcome.kind === "signing") throw new Error("fetch after signing failure");
    return { status: outcome.status, text: async () => "rejected-body" };
  };
  const sender = createSender({ url: URL_TEXT, signer, fetchImpl, delay: async () => {} });
  const handler = createHandler({ sender, validate: validateIncidentEvent });
  return { handler, signerBodies, fetchBodies, attempts: () => signerCalls, fetches: () => fetchCalls };
}

const TERMINAL = ["incident_event_sent", "incident_event_rejected", "incident_event_failed"];

describe("Property 17: Attempts are bounded and end in one terminal line", () => {
  let cap: ConsoleCapture;
  beforeEach(() => {
    cap = captureConsole();
  });
  afterEach(() => {
    cap.restore();
  });

  it("makes at most two attempts and ends in exactly one terminal line", async () => {
    await fc.assert(
      fc.asyncProperty(scriptArb, alarmNameArb, fc.uuid(), async (script, alarm, id) => {
        cap.clear();
        const { handler, signerBodies, fetchBodies, attempts } = build(script);

        const first = verdictOf(script[0] as Outcome);
        const second = verdictOf(script[1] as Outcome);
        const stopsAtFirst = first !== "retryable";
        const expectedAttempts = stopsAtFirst ? 1 : 2;
        const shouldThrow = !stopsAtFirst && second === "retryable";

        let thrown: unknown;
        try {
          await handler(cwEvent(alarm, id));
        } catch (error) {
          thrown = error;
        }

        // At most 2 attempts; stop at the first non-retryable result.
        expect(attempts()).toBe(expectedAttempts);
        expect(attempts()).toBeLessThanOrEqual(2);

        // Identical body on every attempt (signed and sent).
        expect(signerBodies).toHaveLength(expectedAttempts);
        expect(new Set(signerBodies).size).toBe(1);
        for (const body of fetchBodies) expect(body).toBe(signerBodies[0]);

        // Throw only after two retryable failures.
        expect(thrown !== undefined).toBe(shouldThrow);
        if (shouldThrow) {
          expect(thrown).toBeInstanceOf(Error);
          expect((thrown as Error).message).toBe("incident_event_delivery_failed");
        }

        // Exactly one terminal line.
        const terminal = cap.lines().filter((l) => TERMINAL.includes(String(l.parsed?.["msg"])));
        expect(terminal).toHaveLength(1);
        const line = terminal[0];
        const eventId = line?.parsed?.["eventId"];
        expect(typeof eventId).toBe("string");

        const final = stopsAtFirst ? first : second;
        const finalOutcome = script[stopsAtFirst ? 0 : 1] as Outcome;
        const finalStatus = finalOutcome.kind === "status" ? finalOutcome.status : -1;
        if (final === "success") {
          expect(line?.parsed?.["msg"]).toBe("incident_event_sent");
          expect(line?.method).toBe("log");
          expect(Object.keys(line?.parsed ?? {})).toEqual([
            "msg",
            "eventId",
            "action",
            "dedupKey",
            "status",
          ]);
          expect(line?.parsed?.["status"]).toBe(finalStatus);
        } else if (final === "permanent") {
          expect(line?.parsed?.["msg"]).toBe("incident_event_rejected");
          expect(line?.method).toBe("error");
          expect(Object.keys(line?.parsed ?? {})).toEqual(["msg", "eventId", "status", "body"]);
          expect(line?.parsed?.["status"]).toBe(finalStatus);
        } else {
          expect(line?.parsed?.["msg"]).toBe("incident_event_failed");
          expect(line?.method).toBe("error");
          expect(Object.keys(line?.parsed ?? {})).toEqual(["msg", "eventId", "attempt", "reason"]);
          expect(line?.parsed?.["attempt"]).toBe(2);
        }

        // No sent/rejected line for a retryable attempt.
        expect(cap.byMsg("incident_event_sent")).toHaveLength(final === "success" ? 1 : 0);
        expect(cap.byMsg("incident_event_rejected")).toHaveLength(final === "permanent" ? 1 : 0);

        // Retry line only after a retryable first attempt.
        const retries = cap.byMsg("incident_event_retry");
        expect(retries).toHaveLength(stopsAtFirst ? 0 : 1);
        if (!stopsAtFirst) {
          expect(retries[0]?.method).toBe("warn");
          expect(retries[0]?.parsed?.["attempt"]).toBe(1);
          expect(retries[0]?.parsed?.["eventId"]).toBe(eventId);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
