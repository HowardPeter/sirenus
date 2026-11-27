import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseRoute } from "../../src/app/routes";

const KINDS = ["overview", "incident", "incidents", "review", "callback", "light"];

describe("Property 1: path parser", () => {
  /**
   * **Validates: Requirements 2.2**
   */
  it("gives exactly one route for any string and never throws", () => {
    for (const unit of ["grapheme-ascii", "binary", "grapheme"] as const) {
      fc.assert(
        fc.property(fc.string({ unit }), (input) => {
          const route = parseRoute(input);
          expect(KINDS).toContain(route.kind);
          if (route.kind === "incident") expect(route.id.length).toBeGreaterThan(0);
        }),
        { numRuns: 200 },
      );
    }
  });

  /**
   * **Validates: Requirements 2.2, 2.3**
   */
  it("round-trips an encoded incident id, with or without a trailing slash, query or hash", () => {
    fc.assert(
      fc.property(
        fc.string({ unit: "grapheme", minLength: 1 }),
        fc.constantFrom("", "/", "?x=1", "#top"),
        (id, suffix) => {
          expect(parseRoute(`/incidents/${encodeURIComponent(id)}${suffix}`)).toEqual({ kind: "incident", id });
        },
      ),
      { numRuns: 200 },
    );
  });
});
