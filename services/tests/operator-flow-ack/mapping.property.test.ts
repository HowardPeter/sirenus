// Feature: voice-operator, Property 11: Flow_Lambda result follows the Ack_API answer and returns within 4 s even when the Ack_API is slow
// **Validates: Requirements 5.2, 5.3, 5.4, 5.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  DEADLINE_MS,
  MIN_RETRY_LEFT_MS,
  createFlowAckHandler,
  mapAnswer,
  type AckFetch,
  type FlowResult,
} from "../../operator-flow-ack/handler.js";
import { createFakeClock } from "../support/fake-clock.js";

const RETRY_PAUSE_MS = 200;

type Step =
  | { readonly kind: "answer"; readonly latency: number; readonly status: number; readonly text: string }
  | { readonly kind: "error"; readonly latency: number; readonly name: string };

const answerArb: fc.Arbitrary<Step> = fc.record({
  kind: fc.constant("answer" as const),
  latency: fc.integer({ min: 0, max: 6000 }),
  status: fc.constantFrom(200, 201, 204, 400, 403, 404, 409, 429, 500, 502, 503),
  text: fc.oneof(
    fc
      .constantFrom("acked", "already_acked", "not_waiting", "not_found", "bad_request", "other", "")
      .map((result) => JSON.stringify({ result })),
    fc.constantFrom("", "not json", "{", "null", "[]", JSON.stringify({ result: 1 }), JSON.stringify({})),
  ),
});

const errorArb: fc.Arbitrary<Step> = fc.record({
  kind: fc.constant("error" as const),
  latency: fc.integer({ min: 0, max: 6000 }),
  name: fc.constantFrom("TypeError", "AbortError", "TimeoutError", "FetchError"),
});

const scriptArb = fc.array(fc.oneof(answerArb, errorArb), { minLength: 1, maxLength: 2 });

function parseResult(text: string): string | undefined {
  try {
    const r = (JSON.parse(text) as { result?: unknown } | null)?.result;
    return typeof r === "string" ? r : undefined;
  } catch {
    return undefined;
  }
}

const isRetryable = (s: Step): boolean => s.kind === "error" || s.status >= 500;
const mapStep = (s: Step): FlowResult => (s.kind === "error" ? "failed" : mapAnswer(s.status, parseResult(s.text)));

/** Independent model of the handler on a fake clock: expected result and settle time. */
function expected(script: readonly Step[]): { result: FlowResult; at: number } {
  const first = script[0] as Step;
  if (first.latency >= DEADLINE_MS) return { result: "failed", at: DEADLINE_MS };
  const afterFirst = first.latency;
  if (!isRetryable(first) || DEADLINE_MS - afterFirst < MIN_RETRY_LEFT_MS) {
    return { result: mapStep(first), at: afterFirst };
  }
  const second = script[1] ?? first;
  const secondEnd = afterFirst + RETRY_PAUSE_MS + second.latency;
  if (secondEnd >= DEADLINE_MS) return { result: "failed", at: DEADLINE_MS };
  return { result: mapStep(second), at: secondEnd };
}

describe("Feature: voice-operator, Property 11: Flow_Lambda mapping and 4 s budget", () => {
  it("returns the mapped result within 4 s of start for any Ack_API answer, fault or delay", async () => {
    await fc.assert(
      fc.asyncProperty(scriptArb, fc.integer({ min: 0, max: 1_000_000 }), async (script, startMs) => {
        const clock = createFakeClock(startMs);
        let calls = 0;
        const fetchImpl: AckFetch = async () => {
          const step = script[Math.min(calls, script.length - 1)] as Step;
          calls++;
          await clock.sleep(step.latency);
          if (step.kind === "error") {
            const err = new Error("fault");
            err.name = step.name;
            throw err;
          }
          return { status: step.status, text: async () => step.text };
        };
        const handler = createFlowAckHandler({
          ackUrl: "https://abc123.execute-api.us-east-1.amazonaws.com/ack",
          signer: async () => ({ authorization: "sig", "x-amz-date": "d" }),
          fetchImpl,
          clock,
        });
        const event = { Details: { Parameters: { incidentId: "inc-1", tier: "1" } } };

        const settled = await clock.settle(handler(event));

        // 5.5: always an answer, never later than 4 s after start.
        expect(settled.ok).toBe(true);
        if (!settled.ok) return;
        expect(settled.at - startMs).toBeLessThanOrEqual(DEADLINE_MS);
        expect(["acked", "not_waiting", "failed"]).toContain(settled.value.result);

        // 5.2 to 5.4: the result follows the Ack_API answer.
        const want = expected(script);
        expect(settled.value.result).toBe(want.result);
        expect(settled.at - startMs).toBe(want.at);
        expect(calls).toBeLessThanOrEqual(2);
      }),
      { numRuns: 300 },
    );
  });

  it("maps answers per 5.2 to 5.4 for any status and result text", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 599 }),
        fc.option(fc.constantFrom("acked", "already_acked", "not_waiting", "not_found", "x"), { nil: undefined }),
        (status, result) => {
          const want: FlowResult =
            status === 200 && (result === "acked" || result === "already_acked")
              ? "acked"
              : status === 409 && result === "not_waiting"
                ? "not_waiting"
                : "failed";
          expect(mapAnswer(status, result)).toBe(want);
        },
      ),
      { numRuns: 200 },
    );
  });
});
