// Feature: control-room-ui, Property 6: Text order of `listSk` equals order by (epoch ms, incident id)
// **Validates: Requirements 19.1**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildListSk } from "../../engine/table.js";

const idArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/);
// Mix of wide-range and clustered times so equal and near-equal values (different digit counts too) occur.
const msArb = fc.oneof(
  fc.integer({ min: 0, max: Number.MAX_SAFE_INTEGER }),
  fc.integer({ min: 0, max: 20 }),
  fc.integer({ min: 1_700_000_000_000, max: 1_700_000_000_005 }),
);

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

describe("Property 6: listSk text order", () => {
  it("text order of listSk equals order by (epoch ms, incident id)", () => {
    fc.assert(
      fc.property(msArb, idArb, msArb, idArb, (msA, idA, msB, idB) => {
        const byTuple = msA !== msB ? Math.sign(msA - msB) : cmp(idA, idB);
        const byText = cmp(buildListSk(msA, idA), buildListSk(msB, idB));
        expect(byText).toBe(byTuple);
      }),
      { numRuns: 200 },
    );
  });
});
