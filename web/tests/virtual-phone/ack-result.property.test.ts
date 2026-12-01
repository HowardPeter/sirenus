import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapAckResult, sendPhoneAck } from "../../src/virtual-phone/ack";

// Feature: virtual-phone, Property 7: Ack answers map to acked/already_acked/not_waiting;
// anything else, a rejection or a timeout gives `error`.
// **Validates: Requirements 5.6, 5.7, 8.6**

const KNOWN = ["acked", "already_acked", "not_waiting"] as const;
const RUNS = { numRuns: 100 };

const unknownResult = fc
  .anything()
  .filter((v) => typeof v !== "string" || !(KNOWN as readonly string[]).includes(v));

type AckSource = Parameters<typeof sendPhoneAck>[0];
const sourceOf = (ack: (...args: never[]) => unknown): AckSource => ({ ack }) as unknown as AckSource;

describe("Feature: virtual-phone, Property 7", () => {
  it("maps each known answer to itself, whatever other fields it carries", () => {
    fc.assert(
      fc.property(fc.constantFrom(...KNOWN), fc.dictionary(fc.string(), fc.anything()), (result, extra) => {
        expect(mapAckResult({ ...extra, result })).toBe(result);
      }),
      RUNS,
    );
  });

  it("maps any other outcome to error", () => {
    fc.assert(
      fc.property(fc.oneof(fc.anything(), unknownResult.map((result) => ({ result }))), (outcome) => {
        const known =
          typeof outcome === "object" &&
          outcome !== null &&
          (KNOWN as readonly unknown[]).includes((outcome as { result?: unknown }).result);
        if (!known) expect(mapAckResult(outcome)).toBe("error");
      }),
      RUNS,
    );
  });

  it("sendPhoneAck returns the mapped result and sends channel phone with the Incident_Id only", async () => {
    await fc.assert(
      fc.asyncProperty(fc.string({ minLength: 1 }), fc.anything(), async (incidentId, outcome) => {
        const calls: unknown[] = [];
        const source = sourceOf((arg: unknown) => {
          calls.push(arg);
          return Promise.resolve(outcome);
        });
        const got = await sendPhoneAck(source, incidentId, 1000);
        expect(got).toBe(mapAckResult(outcome));
        expect(calls).toEqual([{ incidentId, channel: "phone" }]);
      }),
      RUNS,
    );
  });

  it("sendPhoneAck gives error on a rejection or a synchronous throw", async () => {
    await fc.assert(
      fc.asyncProperty(fc.anything(), fc.boolean(), async (reason, sync) => {
        const source = sourceOf(() => {
          if (sync) throw reason;
          return Promise.reject(reason);
        });
        expect(await sendPhoneAck(source, "inc-1", 1000)).toBe("error");
      }),
      RUNS,
    );
  });

  it("sendPhoneAck gives error when no answer arrives within the timeout", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (timeoutMs) => {
        const source = sourceOf(() => new Promise(() => {}));
        expect(await sendPhoneAck(source, "inc-1", timeoutMs)).toBe("error");
      }),
      RUNS,
    );
  });
});
