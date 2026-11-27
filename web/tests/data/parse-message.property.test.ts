import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseMessage } from "../../src/data/live/parse-message";

/**
 * Property 20: An event only for a well-formed `timeline` envelope; nothing for any other
 * kind, wrong shape or non-JSON text.
 * **Validates: Requirements 10.12, 10.13**
 */

const nonEmpty = fc.string({ minLength: 1 });

const eventArb = fc.record(
  {
    incidentId: nonEmpty,
    seq: fc.integer({ min: 1, max: 1_000_000 }),
    type: nonEmpty,
    at: nonEmpty,
    extra: fc.jsonValue(),
  },
  { requiredKeys: ["incidentId", "seq", "type", "at"] },
);

const notObject = fc
  .jsonValue()
  .filter((v) => typeof v !== "object" || v === null || Array.isArray(v));

describe("Property 20: parseMessage", () => {
  it("returns the event unchanged for any well-formed timeline envelope", () => {
    fc.assert(
      fc.property(eventArb, (event) => {
        const text = JSON.stringify({ kind: "timeline", event });
        expect(parseMessage(text)).toEqual(JSON.parse(text).event);
      }),
    );
  });

  it("returns nothing for any other kind", () => {
    fc.assert(
      fc.property(
        eventArb,
        fc.string().filter((k) => k !== "timeline"),
        (event, kind) => {
          expect(parseMessage(JSON.stringify({ kind, event }))).toBeUndefined();
        },
      ),
    );
  });

  it("returns nothing when the event has the wrong shape", () => {
    const badEvent = fc.oneof(
      fc.constant(undefined),
      notObject,
      eventArb.map(({ incidentId: _i, ...rest }) => rest),
      eventArb.map(({ seq: _s, ...rest }) => rest),
      eventArb.map(({ type: _t, ...rest }) => rest),
      eventArb.map(({ at: _a, ...rest }) => rest),
      eventArb.map((e) => ({ ...e, seq: "1" })),
      eventArb.map((e) => ({ ...e, seq: 0 })),
      eventArb.map((e) => ({ ...e, seq: 1.5 })),
      eventArb.map((e) => ({ ...e, incidentId: 7 })),
    );
    fc.assert(
      fc.property(badEvent, (event) => {
        expect(parseMessage(JSON.stringify({ kind: "timeline", event }))).toBeUndefined();
      }),
    );
  });

  it("returns nothing for JSON that is not an object envelope", () => {
    fc.assert(
      fc.property(notObject, (value) => {
        expect(parseMessage(JSON.stringify(value))).toBeUndefined();
      }),
    );
  });

  it("returns nothing and does not throw for non-JSON text or non-string input", () => {
    const notJson = fc.string().filter((s) => {
      try {
        JSON.parse(s);
        return false;
      } catch {
        return true;
      }
    });
    fc.assert(
      fc.property(notJson, (text) => {
        expect(parseMessage(text)).toBeUndefined();
      }),
    );
    fc.assert(
      fc.property(
        fc.anything().filter((v) => typeof v !== "string"),
        (value) => {
          expect(parseMessage(value)).toBeUndefined();
        },
      ),
    );
  });
});
