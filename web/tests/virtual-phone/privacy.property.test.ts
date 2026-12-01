import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { AckChannel, TimelineEvent } from "../../src/data/data-source";
import { createPhoneRelay, type RelayChannel, type RelayLockManager, type RelayWorker } from "../../src/virtual-phone/relay";

/**
 * Feature: virtual-phone, Property 13: No message the relay sends holds a phone number, token,
 * wait handle or summary; an `ack-request` always leads to an Ack client call with `channel` `phone`.
 * **Validates: Requirements 8.5, 8.9**
 */
const FIELDS: Record<string, readonly string[]> = {
  heartbeat: ["kind"],
  "hello-reply": ["kind", "call"],
  "call-event": ["kind", "type", "incidentId", "at", "tier", "name", "role"],
  "audio-reply": ["kind", "requestId", "ok", "bytes", "mime"],
  "ack-result": ["kind", "requestId", "result"],
};
const CALL_FIELDS = ["type", "incidentId", "at", "tier", "name", "role"];

const hex = (minLength: number, maxLength: number) =>
  fc.string({ unit: fc.constantFrom(..."0123456789abcdef"), minLength, maxLength });
const incidentId = fc.constantFrom("inc-a", "inc-b", "inc-c");
const tier = fc.constantFrom(1 as const, 2 as const);
const at = fc.integer({ min: 0, max: 1_000_000 }).map((n) => new Date(1_700_000_000_000 + n * 1000).toISOString());
const person = { name: fc.constantFrom("Ana", "Bo"), role: fc.constantFrom("primary", "secondary") };
const call = fc.oneof(
  fc.record({ type: fc.constant("call_requested" as const), incidentId, at, tier, ...person }),
  fc.record({ type: fc.constant("acked" as const), incidentId, at, tier, ...person, channel: fc.constantFrom<AckChannel>("web", "phone") }),
  fc.record({ type: fc.constant("escalated" as const), incidentId, at, tier }),
  fc.record({ type: fc.constant("unacknowledged" as const), incidentId, at, tier }),
  fc.record({ type: fc.constant("closed" as const), incidentId, at, sourceOccurredAt: at }),
);
/** Unique marker strings that a leak would carry; they are planted in extra runtime fields of events. */
const secrets = fc.record({
  phone: fc.integer({ min: 1_000_000, max: 9_999_999 }).map((n) => `+1555${n}`),
  token: hex(12, 24).map((s) => `tok${s}`),
  handle: hex(12, 24).map((s) => `wait${s}`),
  summary: hex(8, 16).map((s) => `summary-${s}`),
});
const ackResult = fc.oneof(
  fc.constantFrom("acked", "already_acked", "not_waiting", "other").map((result) => ({ result })),
  fc.constant("junk" as unknown),
);
const requestPlan = fc.array(
  fc.oneof(
    fc.record({ kind: fc.constant("hello" as const) }),
    fc.record({ kind: fc.constant("ack-request" as const), incidentId, requestId: fc.constantFrom("r1", "r2", "r3"), ackReply: ackResult, reject: fc.boolean() }),
    fc.record({ kind: fc.constant("audio-request" as const), incidentId, requestId: fc.constantFrom("r4", "r5"), tier, fails: fc.boolean() }),
  ),
  { minLength: 1, maxLength: 8 },
);

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("message content (Property 13)", () => {
  it("leaks no phone number, token, wait handle or summary, and acks with channel phone", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(call, { maxLength: 12 }), secrets, requestPlan, async (calls, s, plan) => {
        const posted: unknown[] = [];
        const listeners: ((e: { data: unknown }) => void)[] = [];
        const channel: RelayChannel = {
          postMessage: (m) => void posted.push(m),
          addEventListener: (_t, l) => void listeners.push(l),
          removeEventListener: () => undefined,
          close: () => undefined,
        };
        const worker: RelayWorker = { postMessage: () => undefined, addEventListener: () => undefined, terminate: () => undefined };
        const locks: RelayLockManager = { request: (_n, _o, cb) => cb() };
        let onEvent: ((e: TimelineEvent) => void) | undefined;
        const ackCalls: unknown[] = [];
        let ackReply: unknown = { result: "acked" };
        let ackReject = false;
        const source = {
          subscribeEvents: (l: (e: TimelineEvent) => void) => {
            onEvent = l;
            return () => undefined;
          },
          ack: (req: unknown) => {
            ackCalls.push(req);
            return ackReject ? Promise.reject(new Error("x")) : Promise.resolve(ackReply);
          },
        } as never;
        // Events carry source data the relay must drop (runtime extras, beyond the typed fields).
        const events = calls.map(
          (c, i) =>
            ({ ...c, seq: i, phone: s.phone, number: s.phone, taskToken: s.token, waitHandle: s.handle, summary: s.summary }) as unknown as TimelineEvent,
        );
        let audioFails = false;
        const fetchFn = (async () =>
          audioFails
            ? new Response("no", { status: 500 })
            : new Response(new Uint8Array([1, 2, 3]), { headers: { "Content-Type": "audio/mpeg" } })) as unknown as typeof fetch;

        const relay = createPhoneRelay({
          source,
          getOpenTimelines: () => [events],
          audioUrl: "https://example.test/audio",
          getAccessToken: () => s.token,
          fetchFn,
          createChannel: () => channel,
          createWorker: () => worker,
          locks,
        });
        relay.start();
        for (const e of events) onEvent?.(e);

        let expectedAcks = 0;
        for (const step of plan) {
          if (step.kind === "ack-request") {
            ackReply = step.ackReply;
            ackReject = step.reject;
            expectedAcks++;
            const before = ackCalls.length;
            for (const l of listeners) l({ data: { kind: "ack-request", requestId: step.requestId, incidentId: step.incidentId } });
            await flush();
            expect(ackCalls.length).toBe(before + 1);
            expect(ackCalls[before]).toEqual({ incidentId: step.incidentId, channel: "phone" });
          } else if (step.kind === "audio-request") {
            audioFails = step.fails;
            for (const l of listeners) l({ data: { kind: "audio-request", requestId: step.requestId, incidentId: step.incidentId, tier: step.tier } });
            await flush();
          } else {
            for (const l of listeners) l({ data: { kind: "hello" } });
          }
        }
        relay.stop();

        expect(ackCalls).toHaveLength(expectedAcks);
        for (const m of posted) {
          const kind = (m as { kind: string }).kind;
          expect(Object.keys(FIELDS)).toContain(kind);
          for (const key of Object.keys(m as object)) expect(FIELDS[kind]).toContain(key);
          const nested = (m as { call?: object }).call;
          if (nested) for (const key of Object.keys(nested)) expect(CALL_FIELDS).toContain(key);
          const text = JSON.stringify(m);
          for (const secret of [s.phone, s.token, s.handle, s.summary]) expect(text).not.toContain(secret);
        }
      }),
      { numRuns: 100 },
    );
  });
});
