// Feature: control-room-ui, Property 10: Serve and rebuild exactly by the TTL, margin and refresh rules; `fetchedAt` always returned
// **Validates: Requirements 8.2, 8.3, 8.4, 8.5, 8.7**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { decideCache, type StoredContext } from "../../web-context/cache.js";

const SEC = 1000;
const MIN = 60 * SEC;
const DAY = 24 * 60 * MIN;

const closedAtArb = fc.option(fc.integer({ min: 0, max: 10 * DAY }), { nil: undefined });

/** Gaps hit the interesting boundaries (30 s, 15 min, 7 days) as well as arbitrary values. */
const gapArb = fc.oneof(
  fc.integer({ min: 0, max: 2 * MIN }),
  fc.integer({ min: 0, max: 20 * MIN }),
  fc.integer({ min: 0, max: 8 * DAY }),
  fc.constantFrom(0, 29_999, 30_000, 30_001, 15 * MIN - 1, 15 * MIN, 15 * MIN + 1, 7 * DAY - 1, 7 * DAY, 7 * DAY + 1),
);

const stepArb = fc.record({ gapMs: gapArb, refresh: fc.boolean() });

/** Runs a request sequence against the decision; returns what each request served or built. */
function run(closedAtMs: number | undefined, startMs: number, steps: { gapMs: number; refresh: boolean }[]) {
  let stored: StoredContext | undefined;
  let now = startMs;
  const out: {
    now: number;
    refresh: boolean;
    action: "serve" | "build";
    before: StoredContext | undefined;
    returnedFetchedAt: number;
  }[] = [];
  for (const step of steps) {
    now += step.gapMs;
    const before = stored;
    const { action } = decideCache({ stored, closedAtMs, nowMs: now, refresh: step.refresh });
    if (action === "build") stored = { fetchedAtMs: now };
    out.push({ now, refresh: step.refresh, action, before, returnedFetchedAt: stored!.fetchedAtMs });
  }
  return out;
}

describe("Property 10: context cache decision", () => {
  it("serves and rebuilds exactly by the TTL, margin and refresh rules and always returns fetchedAt", () => {
    fc.assert(
      fc.property(
        closedAtArb,
        fc.integer({ min: 0, max: 10 * DAY }),
        fc.array(stepArb, { minLength: 1, maxLength: 25 }),
        (closedAtMs, startMs, steps) => {
          for (const r of run(closedAtMs, startMs, steps)) {
            if (!r.before) {
              expect(r.action).toBe("build"); // nothing stored (8.1)
              expect(r.returnedFetchedAt).toBe(r.now);
              continue;
            }
            const age = r.now - r.before.fetchedAtMs;
            const frozen = closedAtMs !== undefined && r.before.fetchedAtMs - closedAtMs >= 15 * MIN;
            const ttl = frozen ? 7 * DAY : 30 * SEC; // open 8.2, closed after margin 8.3, closed too early 8.7
            const expired = age >= ttl;
            const refreshBypass = r.refresh && age >= 30 * SEC; // at most one bypass per 30 s (8.4)
            const expected = expired || refreshBypass ? "build" : "serve";
            expect(r.action).toBe(expected);
            // fetchedAt is the stored time when served, the new build time otherwise (8.5)
            expect(r.returnedFetchedAt).toBe(expected === "serve" ? r.before.fetchedAtMs : r.now);
          }
        },
      ),
      { numRuns: 200 },
    );
  });

  it("serves an open or too-early-closed reply only while younger than 30 s", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 10 * DAY }),
        fc.option(fc.integer({ min: -DAY, max: 15 * MIN - 1 }), { nil: undefined }),
        fc.integer({ min: 0, max: 7 * DAY }),
        fc.boolean(),
        (fetchedAtMs, afterCloseMs, ageMs, refresh) => {
          // closed time chosen so fetchedAt - closedAt is below the margin, or the incident is open
          const closedAtMs = afterCloseMs === undefined ? undefined : fetchedAtMs - afterCloseMs;
          const d = decideCache({ stored: { fetchedAtMs }, closedAtMs, nowMs: fetchedAtMs + ageMs, refresh });
          expect(d.action).toBe(ageMs >= 30 * SEC ? "build" : "serve");
        },
      ),
    );
  });

  it("serves a reply fetched at least 15 minutes after close for 7 days without refresh", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: DAY }),
        fc.integer({ min: 15 * MIN, max: 2 * DAY }),
        fc.integer({ min: 0, max: 7 * DAY - 1 }),
        (closedAtMs, afterCloseMs, ageMs) => {
          const fetchedAtMs = closedAtMs + afterCloseMs;
          const d = decideCache({ stored: { fetchedAtMs }, closedAtMs, nowMs: fetchedAtMs + ageMs, refresh: false });
          expect(d.action).toBe("serve");
          const expired = decideCache({ stored: { fetchedAtMs }, closedAtMs, nowMs: fetchedAtMs + 7 * DAY, refresh: false });
          expect(expired.action).toBe("build");
        },
      ),
    );
  });
});
