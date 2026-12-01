// Feature: virtual-phone, Property 12: unknown shapes are ignored with no reply;
// each example parses as its own `kind`.
// **Validates: Requirements 8.7**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseMessage, parsePhoneMessage, parseRelayMessage } from "../../src/messages";
import ackRequest from "../support/ack-request.json";
import ackResult from "../support/ack-result.json";
import audioReply from "../support/audio-reply.json";
import audioRequest from "../support/audio-request.json";
import callEvent from "../support/call-event.json";
import heartbeat from "../support/heartbeat.json";
import hello from "../support/hello.json";
import helloReply from "../support/hello-reply.json";

const NUM_RUNS = 100;

const examples: Record<string, Record<string, unknown>> = {
  "ack-request": ackRequest,
  "ack-result": ackResult,
  "audio-reply": audioReply,
  "audio-request": audioRequest,
  "call-event": callEvent,
  heartbeat,
  hello,
  "hello-reply": helloReply,
};
const KINDS = Object.keys(examples);
const exampleArb = fc.constantFrom(...KINDS);
const ex = (kind: string): Record<string, unknown> => examples[kind] ?? {};

describe("Feature: virtual-phone, Property 12", () => {
  it("each example parses as its own kind", () => {
    expect(KINDS).toHaveLength(8);
    fc.assert(
      fc.property(exampleArb, (kind) => {
        expect(ex(kind).kind).toBe(kind);
        expect(parseMessage(ex(kind))?.kind).toBe(kind);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("an example accepted by one side is ignored by the other", () => {
    const toPhone = ["hello-reply", "heartbeat", "call-event", "audio-reply", "ack-result"];
    fc.assert(
      fc.property(exampleArb, (kind) => {
        const relaySide = parseRelayMessage(ex(kind)) !== undefined;
        const phoneSide = parsePhoneMessage(ex(kind)) !== undefined;
        expect(relaySide).toBe(toPhone.includes(kind));
        expect(phoneSide).toBe(!toPhone.includes(kind));
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("any value with an unknown kind is ignored", () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.jsonValue(),
          fc.record({ kind: fc.string() }, { requiredKeys: ["kind"] }),
          fc.dictionary(fc.string(), fc.jsonValue()),
        ),
        (value) => {
          const kind = (value as { kind?: unknown } | null)?.kind;
          fc.pre(typeof value !== "object" || value === null || !KINDS.includes(kind as string));
          expect(parseMessage(value)).toBeUndefined();
          expect(parseRelayMessage(value)).toBeUndefined();
          expect(parsePhoneMessage(value)).toBeUndefined();
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("an example with an extra top-level field is ignored", () => {
    fc.assert(
      fc.property(
        exampleArb,
        fc.string({ minLength: 1 }).filter((k) => !["__proto__"].includes(k)),
        fc.jsonValue(),
        (kind, key, extra) => {
          fc.pre(!(key in ex(kind)));
          const value = Object.defineProperty({ ...ex(kind) }, key, {
            value: extra,
            enumerable: true,
          });
          expect(parseMessage(value)).toBeUndefined();
        },
      ),
      { numRuns: NUM_RUNS },
    );
  });

  it("an example missing a required field is ignored", () => {
    // Optional fields: hello-reply.call; call-event tier, name, role.
    const optional = new Set(["hello-reply.call", "call-event.tier", "call-event.name", "call-event.role"]);
    const cases = KINDS.flatMap((kind) =>
      Object.keys(ex(kind))
        .filter((f) => !optional.has(`${kind}.${f}`))
        .map((f) => [kind, f] as const),
    );
    fc.assert(
      fc.property(fc.constantFrom(...cases), (c) => {
        const [kind, field] = c;
        const { [field]: _removed, ...rest } = ex(kind);
        expect(parseMessage(rest)).toBeUndefined();
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("a call with an extra field is ignored inside hello-reply", () => {
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), (extra) => {
        const call = { ...(helloReply.call as Record<string, unknown>) };
        fc.pre(!(extra in call) && extra !== "__proto__");
        expect(parseMessage({ kind: "hello-reply", call: { ...call, [extra]: 1 } })).toBeUndefined();
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
