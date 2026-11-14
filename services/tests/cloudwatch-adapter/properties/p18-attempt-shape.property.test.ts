// Feature: escalation-adapter, Property 18: Every attempt is a fresh signed manual-redirect POST
// **Validates: Requirements 11.1, 11.2, 11.6, 11.7, 11.10**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentEventV0 } from "../../../../contracts/incident-event/v0/types";
import { createSender, type FetchLike } from "../../../cloudwatch-adapter/sender.js";
import type { Signer, UnsignedRequest } from "../../../cloudwatch-adapter/signer.js";

const RUNS = 150;
const SEED = 20261118;
const URL_TEXT = "https://abc123.execute-api.us-east-1.amazonaws.com/ingest";

type Init = Parameters<FetchLike>[1];

const eventArb: fc.Arbitrary<IncidentEventV0> = fc
  .record({
    eventId: fc.uuid(),
    level: fc.constantFrom(1, 2),
    alarm: fc.stringMatching(/^[a-z0-9-]{1,30}$/),
    summary: fc.string({ minLength: 1, maxLength: 140 }).filter((s) => s.trim().length > 0),
  })
  .map(
    ({ eventId, level, alarm, summary }) =>
      ({
        schemaVersion: "0",
        eventId,
        action: "open",
        level,
        dedupKey: `arn:aws:cloudwatch:us-east-1:111122223333:alarm:${alarm}`,
        source: {
          kind: "cloudwatch-alarm",
          ref: `arn:aws:cloudwatch:us-east-1:111122223333:alarm:${alarm}`,
        },
        summary,
        occurredAt: "2026-11-03T08:15:30.123Z",
      }) as IncidentEventV0,
  );

/** Outcomes that force a second attempt: retryable statuses or a network error. */
const retryableArb: fc.Arbitrary<number | "network"> = fc.oneof(
  fc.integer({ min: 500, max: 599 }),
  fc.integer({ min: 401, max: 412 }),
  fc.constant("network" as const),
);

function rig(outcomes: (number | "network")[], signerFailsOn: number[] = []) {
  const fetchCalls: { url: string; init: Init }[] = [];
  const signerReqs: UnsignedRequest[] = [];
  let signerCalls = 0;
  const signer: Signer = async (req) => {
    signerCalls += 1;
    signerReqs.push(req);
    if (signerFailsOn.includes(signerCalls)) throw new Error("no credentials");
    return { authorization: `sig-${signerCalls}`, "x-amz-date": `date-${signerCalls}` };
  };
  const fetchImpl: FetchLike = async (url, init) => {
    fetchCalls.push({ url, init });
    const next = outcomes[fetchCalls.length - 1];
    if (next === undefined) throw new Error("unexpected fetch");
    if (next === "network") throw new Error("socket hang up");
    return { status: next, text: async () => "" };
  };
  const sender = createSender({ url: URL_TEXT, signer, fetchImpl, delay: async () => {} });
  return { sender, fetchCalls, signerReqs };
}

describe("Property 18: Every attempt is a fresh signed manual-redirect POST", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("every attempt is a POST with redirect manual, a signal and identical body bytes", async () => {
    await fc.assert(
      fc.asyncProperty(eventArb, retryableArb, retryableArb, async (event, a, b) => {
        const { sender, fetchCalls, signerReqs } = rig([a, b]);
        const out = await sender.send(event);
        expect(out.attempts).toBe(2);
        expect(fetchCalls).toHaveLength(2);
        const expectedBody = JSON.stringify(event);
        for (const { url, init } of fetchCalls) {
          expect(url).toBe(URL_TEXT);
          expect(init.method).toBe("POST");
          expect(init.redirect).toBe("manual");
          expect(init.signal).toBeInstanceOf(AbortSignal);
          expect(init.headers["content-type"]).toBe("application/json");
          expect(init.body).toBe(expectedBody);
        }
        // Signer sees the exact body that is sent.
        for (const req of signerReqs) expect(req.body).toBe(expectedBody);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("the signer is called afresh for each attempt and each attempt carries its own signature", async () => {
    await fc.assert(
      fc.asyncProperty(eventArb, retryableArb, retryableArb, async (event, a, b) => {
        const { sender, fetchCalls, signerReqs } = rig([a, b]);
        await sender.send(event);
        expect(signerReqs).toHaveLength(2);
        const [first, second] = fetchCalls;
        expect(first?.init.headers["authorization"]).toBe("sig-1");
        expect(second?.init.headers["authorization"]).toBe("sig-2");
        expect(first?.init.headers["x-amz-date"]).not.toBe(second?.init.headers["x-amz-date"]);
        // Each attempt has its own signal object.
        expect(first?.init.signal).not.toBe(second?.init.signal);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("a signing failure sends nothing for that attempt; fetch count equals successful signings", async () => {
    const failuresArb = fc.subarray([1, 2], { minLength: 1 });
    await fc.assert(
      fc.asyncProperty(eventArb, failuresArb, retryableArb, async (event, fails, outcome) => {
        const { sender, fetchCalls, signerReqs } = rig([outcome, outcome], fails);
        const out = await sender.send(event);
        expect(signerReqs).toHaveLength(2);
        expect(fetchCalls).toHaveLength(2 - fails.length);
        if (fails.length === 2) {
          expect(out).toEqual({ kind: "failed", reason: "signing_error", attempts: 2 });
        }
        for (const { init } of fetchCalls) {
          expect(init.method).toBe("POST");
          expect(init.redirect).toBe("manual");
          expect(init.body).toBe(JSON.stringify(event));
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("a single successful attempt is also a signed manual-redirect POST", async () => {
    await fc.assert(
      fc.asyncProperty(eventArb, fc.integer({ min: 200, max: 299 }), async (event, status) => {
        const { sender, fetchCalls, signerReqs } = rig([status]);
        const out = await sender.send(event);
        expect(out).toEqual({ kind: "sent", status, attempts: 1 });
        expect(signerReqs).toHaveLength(1);
        expect(fetchCalls).toHaveLength(1);
        expect(fetchCalls[0]?.init.method).toBe("POST");
        expect(fetchCalls[0]?.init.redirect).toBe("manual");
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
