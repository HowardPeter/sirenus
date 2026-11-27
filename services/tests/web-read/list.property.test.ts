// Feature: control-room-ui, Property 3: Newest-first subset of the status, at most `limit`, at most 5 full
// index pages (generated page sizes; the fake table receives no per-page `Limit`), no incident without
// list attributes, `incomplete` exactly when the cap is hit first
// **Validates: Requirements 3.1, 3.2, 3.4, 3.6, 3.8, 3.9, 3.10**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { buildListSk, LIST_PARTITION } from "../../engine/table.js";
import {
  listIncidents,
  MAX_INDEX_PAGES,
  type IncidentIndex,
  type IndexPageKey,
} from "../../web-read/list.js";

type Item = Readonly<Record<string, unknown>>;

interface Row {
  readonly id: string;
  readonly ms: number;
  readonly status: "open" | "closed";
  readonly hasListAttrs: boolean;
}

const rowsArb = fc
  .uniqueArray(fc.integer({ min: 0, max: 5_000 }), { minLength: 0, maxLength: 80 })
  .chain((times) =>
    fc.tuple(
      ...times.map((ms) =>
        fc.record({
          ms: fc.constant(1_700_000_000_000 + ms),
          status: fc.constantFrom<"open" | "closed">("open", "closed"),
          hasListAttrs: fc.boolean(),
        }),
      ),
    ),
  )
  .map((rows) => rows.map((row, i): Row => ({ ...row, id: `inc-${i}` })));

const toItem = (row: Row): Item => ({
  pk: row.id,
  sk: "META",
  status: row.status,
  ...(row.hasListAttrs && {
    listPk: LIST_PARTITION,
    listSk: buildListSk(row.ms, row.id),
  }),
});

interface FakeIndex extends IncidentIndex {
  readonly calls: { startKey: IndexPageKey | undefined; argCount: number }[];
}

/** Serves the items in the given order as full pages of the generated sizes, cycling through them. */
function fakeIndex(items: readonly Item[], pageSizes: readonly number[]): FakeIndex {
  const calls: FakeIndex["calls"] = [];
  const pages: Item[][] = [];
  let at = 0;
  for (let n = 0; at < items.length; n += 1) {
    const size = pageSizes[n % pageSizes.length] ?? 1;
    pages.push(items.slice(at, at + size));
    at += size;
  }
  return {
    calls,
    // The port takes only the start key: a caller cannot set a per-page limit (3.10).
    async queryPage(...args: [IndexPageKey | undefined]) {
      calls.push({ startKey: args[0], argCount: args.length });
      const n = args[0] === undefined ? 0 : Number(args[0]["page"]);
      return {
        items: pages[n] ?? [],
        ...(n + 1 < pages.length && { nextKey: { page: n + 1 } }),
      };
    },
  };
}

describe("Property 3: list reader", () => {
  it("newest-first status subset, capped by limit and 5 full pages, incomplete exactly when the cap hits first", async () => {
    await fc.assert(
      fc.asyncProperty(
        rowsArb,
        fc.array(fc.integer({ min: 1, max: 30 }), { minLength: 1, maxLength: 6 }),
        fc.constantFrom<"open" | "closed">("open", "closed"),
        fc.integer({ min: 1, max: 50 }),
        async (rows, pageSizes, status, limit) => {
          // Index order: newest first. Rows without list attributes are mixed in to prove they are never listed.
          const ordered = [...rows].sort((a, b) => b.ms - a.ms).map(toItem);
          const index = fakeIndex(ordered, pageSizes);
          const result = await listIncidents(index, { status, limit });

          // Model: the items of the first 5 full pages, filtered, cut at limit.
          let readEnd = 0;
          let pagesTotal = 0;
          for (let at = 0; at < ordered.length; pagesTotal += 1) {
            at += pageSizes[pagesTotal % pageSizes.length] ?? 1;
            if (pagesTotal < MAX_INDEX_PAGES) readEnd = Math.min(at, ordered.length);
          }
          const matching = ordered
            .slice(0, readEnd)
            .filter((item) => item["listPk"] !== undefined && item["status"] === status);
          const expected = matching.slice(0, limit);
          const capHitFirst = matching.length < limit && pagesTotal > MAX_INDEX_PAGES;

          // 3.1, 3.2, 3.6: subset of the status, newest first, at most limit.
          expect(result.items).toEqual(expected);
          expect(result.items.length).toBeLessThanOrEqual(limit);
          for (const item of result.items) expect(item["status"]).toBe(status);
          const keys = result.items.map((item) => String(item["listSk"]));
          expect(keys).toEqual([...keys].sort().reverse());
          // 3.4: nothing without list attributes.
          for (const item of result.items) expect(typeof item["listSk"]).toBe("string");
          // 3.8, 3.10: at most 5 pages, each a full page, no page size argument.
          expect(index.calls.length).toBeLessThanOrEqual(MAX_INDEX_PAGES);
          for (const call of index.calls) expect(call.argCount).toBe(1);
          // 3.9: incomplete exactly when the cap hit before limit and before the end.
          expect(result.incomplete === true).toBe(capHitFirst);
          if (!capHitFirst) expect("incomplete" in result).toBe(false);
        },
      ),
      { numRuns: 200 },
    );
  });
});
