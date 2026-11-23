// Feature: fake-device, Property 11: one match resolves, none is "device not registered", several is "ambiguous"
// **Validates: Requirements 3.2, 3.3, 3.4**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { resolveThingName } from "../../src/core/outputs.ts";

const RUNS = 150;
const NAME_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-".split("");

const nameArb = fc.string({ unit: fc.constantFrom(...NAME_CHARS), minLength: 1, maxLength: 12 });
const prefixArb = fc.string({ unit: fc.constantFrom(...NAME_CHARS), minLength: 0, maxLength: 12 });
const otherArb = fc.string({ unit: fc.constantFrom(...NAME_CHARS, "."), minLength: 0, maxLength: 20 });

/** Entry that ends in `-<name>`. */
const matching = (name: string) => prefixArb.map((p) => `${p}-${name}`);

/** Unrelated entries that do not end in `-<name>`. */
const nonMatching = (name: string) =>
  fc.array(otherArb.filter((d) => !d.endsWith(`-${name}`)), { maxLength: 6 });

/** Insert items into a list at arbitrary positions. */
function interleave(base: string[], items: string[], seeds: number[]): string[] {
  const out = [...base];
  items.forEach((item, i) => {
    const pos = (seeds[i] ?? 0) % (out.length + 1);
    out.splice(pos, 0, item);
  });
  return out;
}

const seedsArb = fc.array(fc.nat(), { minLength: 8, maxLength: 8 });

describe("Property 11: Thing_Name resolution", () => {
  it("Feature: fake-device, Property 11 - exactly one match resolves to that entry", () => {
    fc.assert(
      fc.property(nameArb.chain((n) => fc.tuple(fc.constant(n), matching(n), nonMatching(n), seedsArb)), ([name, hit, others, seeds]) => {
        const devices = interleave(others, [hit], seeds);
        const r = resolveThingName(devices, name);
        expect(r).toEqual({ ok: true, value: hit });
      }),
      { numRuns: RUNS },
    );
  });

  it("Feature: fake-device, Property 11 - no match is device not registered", () => {
    fc.assert(
      fc.property(nameArb.chain((n) => fc.tuple(fc.constant(n), nonMatching(n))), ([name, others]) => {
        const r = resolveThingName(others, name);
        expect(r.ok).toBe(false);
        if (!r.ok) {
          expect(r.error.kind).toBe("device-not-registered");
          expect(r.error.message).toContain("device not registered");
        }
      }),
      { numRuns: RUNS },
    );
  });

  it("Feature: fake-device, Property 11 - several matches are ambiguous", () => {
    fc.assert(
      fc.property(
        nameArb.chain((n) =>
          fc.tuple(fc.constant(n), fc.array(matching(n), { minLength: 2, maxLength: 4 }), nonMatching(n), seedsArb),
        ),
        ([name, hits, others, seeds]) => {
          const devices = interleave(others, hits, seeds);
          const r = resolveThingName(devices, name);
          expect(r.ok).toBe(false);
          if (!r.ok) {
            expect(r.error.kind).toBe("device-ambiguous");
            expect(r.error.message).toContain("ambiguous");
          }
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("a name that is a suffix of another entry is ambiguous, not guessed (3.4)", () => {
    const r = resolveThingName(["sirenus-dev-sim-1", "old-sim-1", "sirenus-dev-sim-2"], "sim-1");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error.kind).toBe("device-ambiguous");
  });
});
