// Feature: voice-operator, Property 6: Placed or failed within 5 s on a fake clock; only transient errors retried
// **Validates: Requirements 3.2, 7.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  ATTEMPT_CAP_MS,
  DEADLINE_EXCEEDED,
  DEADLINE_MS,
  MAX_ATTEMPTS,
  MIN_ATTEMPT_MS,
  PAUSES_MS,
  isTransientError,
  startBudget,
} from "../../shared/call-budget.js";
import { createFakeClock } from "../support/fake-clock.js";

const TRANSIENT = ["ThrottlingException", "ServiceUnavailable", "InternalServiceException", "RequestTimeout", "TimeoutError"];
const FINAL = ["ParameterNotFound", "AccessDeniedException", "InvalidParameterException", "OutboundContactNotPermittedException", "LimitExceededException", "DestinationNotAllowedException"];

type Step =
  | { readonly latency: number; readonly kind: "ok" }
  | { readonly latency: number; readonly kind: "error"; readonly name: string };

const stepArb: fc.Arbitrary<Step> = fc.oneof(
  fc.record({ latency: fc.integer({ min: 0, max: 3000 }), kind: fc.constant("ok" as const) }),
  fc.record({
    latency: fc.integer({ min: 0, max: 3000 }),
    kind: fc.constant("error" as const),
    name: fc.constantFrom(...TRANSIENT, ...FINAL),
  }),
);

const scriptArb = fc.array(stepArb, { minLength: 1, maxLength: 4 });

interface Call {
  startedAt: number;
  cap: number;
  step: Step;
  timedOut: boolean;
  finishedAt: number;
  retriable: boolean;
}

describe("Feature: voice-operator, Property 6: retry budget", () => {
  it("settles within 5 s, never exceeds 3 attempts, and retries only transient errors", async () => {
    await fc.assert(
      fc.asyncProperty(scriptArb, fc.integer({ min: 0, max: 2000 }), async (script, setupMs) => {
        const clock = createFakeClock();
        const budget = startBudget(clock);
        clock.advance(setupMs); // shared prefix and SSM read spend part of the deadline first
        const calls: Call[] = [];

        const op = async (cap: number): Promise<string> => {
          const step = script[Math.min(calls.length, script.length - 1)] as Step;
          const call: Call = {
            startedAt: clock.now(),
            cap,
            step,
            timedOut: step.latency >= cap,
            finishedAt: clock.now() + Math.min(step.latency, cap),
            retriable: false,
          };
          call.retriable = call.timedOut || (step.kind === "error" && TRANSIENT.includes(step.name));
          calls.push(call);
          await clock.sleep(step.latency);
          if (step.kind === "ok") return "contact";
          const err = new Error(step.name);
          err.name = step.name;
          throw err;
        };

        const result = await clock.settle(budget.run(op));

        // 7.5: placed or failed within 5 s of step start.
        expect(result.at).toBeLessThanOrEqual(DEADLINE_MS);
        expect(calls.length).toBeLessThanOrEqual(MAX_ATTEMPTS);

        calls.forEach((c, i) => {
          expect(c.cap).toBeGreaterThanOrEqual(MIN_ATTEMPT_MS);
          expect(c.cap).toBeLessThanOrEqual(ATTEMPT_CAP_MS);
          expect(c.startedAt + c.cap).toBeLessThanOrEqual(DEADLINE_MS);
          if (i > 0) {
            const prev = calls[i - 1] as Call;
            // 3.2: only a transient error or an attempt timeout is followed by another attempt.
            expect(prev.retriable).toBe(true);
            expect(c.startedAt).toBeGreaterThanOrEqual(prev.finishedAt + (PAUSES_MS[i - 1] ?? 0));
          }
        });

        if (result.ok) {
          const last = calls[calls.length - 1] as Call;
          expect(last.step.kind).toBe("ok");
          expect(last.timedOut).toBe(false);
        } else {
          const last = calls[calls.length - 1];
          const name = (result.error as Error).name;
          if (name === DEADLINE_EXCEEDED) {
            // Out of budget: no further attempt could start.
            if (last) {
              expect(last.retriable).toBe(true);
              expect(calls.length).toBeLessThan(MAX_ATTEMPTS);
              const pause = PAUSES_MS[calls.length - 1] ?? 0;
              const left = DEADLINE_MS - last.finishedAt;
              expect(left <= pause || left - pause < MIN_ATTEMPT_MS).toBe(true);
            } else {
              expect(DEADLINE_MS - setupMs).toBeLessThan(MIN_ATTEMPT_MS);
            }
          } else {
            // The last attempt's own error: final at once, or attempts used up.
            const l = last as Call;
            expect(name).toBe(l.timedOut ? "TimeoutError" : (l.step as { name: string }).name);
            expect(!l.retriable || calls.length === MAX_ATTEMPTS).toBe(true);
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it("classifies only the listed throttling, unavailable, internal and timeout names as transient", () => {
    fc.assert(
      fc.property(fc.constantFrom(...TRANSIENT, ...FINAL), (name) => {
        expect(isTransientError({ name })).toBe(TRANSIENT.includes(name));
      }),
      { numRuns: 100 },
    );
  });
});
