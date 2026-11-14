// Feature: escalation-adapter, Property 16: Retry classification
// **Validates: Requirements 12.4, 12.6, 12.7**
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IncidentEventV0 } from "../../../../contracts/incident-event/v0/types";
import { classifyStatus, createSender, type FetchLike } from "../../../cloudwatch-adapter/sender.js";
import type { Signer } from "../../../cloudwatch-adapter/signer.js";

const RUNS = 200;
const SEED = 20261116;
const URL_TEXT = "https://abc123.execute-api.us-east-1.amazonaws.com/ingest";

const EVENT = {
  schemaVersion: "0",
  eventId: "6a7e8d4f-3b1c-4e2a-9f0d-1c2b3a4d5e6f",
  action: "open",
  level: 2,
  dedupKey: "arn:aws:cloudwatch:us-east-1:111122223333:alarm:fake-alarm",
  source: { kind: "cloudwatch-alarm", ref: "arn:aws:cloudwatch:us-east-1:111122223333:alarm:fake-alarm" },
  summary: "Fake alarm summary.",
  occurredAt: "2026-11-03T08:15:30.123Z",
} as IncidentEventV0;

type Expected = "success" | "retryable" | "permanent";

function expectedClass(status: number): Expected {
  if (status >= 200 && status <= 299) return "success";
  if (status === 400 || status === 413) return "permanent";
  if (status >= 400 && status <= 499) return "retryable";
  if (status >= 500 && status <= 599) return "retryable";
  return "permanent";
}

/** Sender with a scripted fake fetch that always returns `status`. */
function rig(statuses: number[]) {
  const state = { fetchCalls: 0, signerCalls: 0, delays: [] as number[] };
  const signer: Signer = async () => {
    state.signerCalls += 1;
    return { authorization: `sig-${state.signerCalls}` };
  };
  const fetchImpl: FetchLike = async () => {
    const status = statuses[state.fetchCalls];
    state.fetchCalls += 1;
    if (status === undefined) throw new Error("unexpected fetch");
    return { status, text: async () => "body" };
  };
  const sender = createSender({
    url: URL_TEXT,
    signer,
    fetchImpl,
    delay: async (ms) => {
      state.delays.push(ms);
    },
  });
  return { state, sender };
}

const statusArb = fc.integer({ min: 100, max: 599 });

describe("Property 16: Retry classification", () => {
  beforeEach(() => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("classifyStatus matches the table for every status 100..599", () => {
    fc.assert(
      fc.property(statusArb, (status) => {
        expect(classifyStatus(status)).toBe(expectedClass(status));
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("classifyStatus is permanent for any integer outside 100..599", () => {
    const outside = fc.oneof(
      fc.integer({ min: -1000, max: 99 }),
      fc.integer({ min: 600, max: 5000 }),
    );
    fc.assert(
      fc.property(outside, (status) => {
        expect(classifyStatus(status)).toBe("permanent");
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("classifyStatus covers each boundary exactly", () => {
    const table: [number, Expected][] = [
      [100, "permanent"], [199, "permanent"], [200, "success"], [299, "success"],
      [300, "permanent"], [399, "permanent"], [400, "permanent"], [401, "retryable"],
      [412, "retryable"], [413, "permanent"], [414, "retryable"], [499, "retryable"],
      [500, "retryable"], [599, "retryable"], [600, "permanent"],
    ];
    for (const [status, cls] of table) expect(classifyStatus(status)).toBe(cls);
  });

  it("Sender acts on the class: sent / rejected without retry / retried then failed", async () => {
    await fc.assert(
      fc.asyncProperty(statusArb, async (status) => {
        const cls = expectedClass(status);
        const { state, sender } = rig([status, status]);
        const out = await sender.send(EVENT);
        if (cls === "success") {
          expect(out).toEqual({ kind: "sent", status, attempts: 1 });
          expect(state.fetchCalls).toBe(1);
          expect(state.delays).toEqual([]);
        } else if (cls === "permanent") {
          expect(out).toEqual({ kind: "rejected", status, body: "body", attempts: 1 });
          expect(state.fetchCalls).toBe(1);
          expect(state.delays).toEqual([]);
        } else {
          expect(out).toEqual({ kind: "failed", reason: `http_${status}`, attempts: 2 });
          expect(state.fetchCalls).toBe(2);
          expect(state.signerCalls).toBe(2);
          expect(state.delays).toEqual([1000]);
        }
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });

  it("a retryable status followed by a 2xx ends as sent on attempt 2", async () => {
    const retryable = statusArb.filter((s) => expectedClass(s) === "retryable");
    const success = fc.integer({ min: 200, max: 299 });
    await fc.assert(
      fc.asyncProperty(retryable, success, async (first, second) => {
        const { state, sender } = rig([first, second]);
        const out = await sender.send(EVENT);
        expect(out).toEqual({ kind: "sent", status: second, attempts: 2 });
        expect(state.fetchCalls).toBe(2);
        expect(state.delays).toEqual([1000]);
      }),
      { numRuns: RUNS, seed: SEED },
    );
  });
});
