// Feature: voice-operator, Property 8: Script determinism
// **Validates: Requirements 4.1, 4.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  buildScript,
  elapsedWording,
  PRIMARY_UNANSWERED_SENTENCE,
  type ScriptInput,
  type ScriptLevel,
  type ScriptTier,
} from "../../shared/operator-script";

const RUNS = { numRuns: 150 };

const level = fc.constantFrom<ScriptLevel>(0, 1, 2, 3);
const tier = fc.constantFrom<ScriptTier>(1, 2);
const text = fc.string({ minLength: 1, maxLength: 60 });
const input: fc.Arbitrary<ScriptInput> = fc.record({
  level,
  summary: text,
  elapsedSeconds: fc.integer({ min: 0, max: 36000 }),
  tier,
  onCallName: text,
});

/** Splits a Script into its sentences (one prosody element each). */
function sentences(script: string): string[] {
  return [...script.matchAll(/<prosody rate="slow">(.*?)<\/prosody>/gs)].map((m) => m[1] ?? "");
}

type Slot = "calling" | "level" | "summary" | "elapsed" | "fixed";

/** Names the slot a sentence belongs to; the summary sentence follows the level sentence. */
function slots(ss: string[]): Slot[] {
  return ss.map((s, i) =>
    s.startsWith("Calling ")
      ? "calling"
      : s.startsWith("Incident level ")
        ? "level"
        : s.startsWith("The alarm fired ")
          ? "elapsed"
          : ss[i - 1]?.startsWith("Incident level ")
            ? "summary"
            : "fixed",
  );
}

/** Slots whose sentence differs between two scripts that have the same sentence count. */
function changedSlots(a: ScriptInput, b: ScriptInput): Slot[] {
  const sa = sentences(buildScript(a));
  const sb = sentences(buildScript(b));
  expect(sb.length).toBe(sa.length);
  const kinds = slots(sa);
  return sa.flatMap((s, i) => (s === sb[i] ? [] : [kinds[i]!]));
}

describe("Feature: voice-operator, Property 8: Script determinism", () => {
  it("equal inputs give an identical Script", () => {
    fc.assert(
      fc.property(input, (a) => {
        expect(buildScript({ ...a })).toBe(buildScript({ ...a }));
      }),
      RUNS,
    );
  });

  it("changing the level changes only the level sentence", () => {
    fc.assert(
      fc.property(input, level, (a, l) => {
        fc.pre(l !== a.level);
        expect(changedSlots(a, { ...a, level: l })).toEqual(["level"]);
      }),
      RUNS,
    );
  });

  it("changing the name changes only the calling sentence", () => {
    fc.assert(
      fc.property(input, text, (a, n) => {
        fc.pre(n !== a.onCallName);
        expect(changedSlots(a, { ...a, onCallName: n })).toEqual(["calling"]);
      }),
      RUNS,
    );
  });

  it("changing the summary changes only the summary sentence", () => {
    fc.assert(
      fc.property(input, text, (a, s) => {
        fc.pre(s !== a.summary);
        expect(changedSlots(a, { ...a, summary: s })).toEqual(["summary"]);
      }),
      RUNS,
    );
  });

  it("changing elapsed time changes only the elapsed sentence, and only when the wording changes", () => {
    fc.assert(
      fc.property(input, fc.integer({ min: 0, max: 36000 }), (a, e) => {
        const changed = changedSlots(a, { ...a, elapsedSeconds: e });
        const sameWording = elapsedWording(e) === elapsedWording(a.elapsedSeconds);
        expect(changed).toEqual(sameWording ? [] : ["elapsed"]);
      }),
      RUNS,
    );
  });

  it("changing the tier only adds or removes the primary-unanswered sentence", () => {
    fc.assert(
      fc.property(input, (a) => {
        const one = sentences(buildScript({ ...a, tier: 1 }));
        const two = sentences(buildScript({ ...a, tier: 2 }));
        expect(one).not.toContain(PRIMARY_UNANSWERED_SENTENCE);
        expect(two.filter((s) => s === PRIMARY_UNANSWERED_SENTENCE)).toHaveLength(1);
        expect(two.filter((s) => s !== PRIMARY_UNANSWERED_SENTENCE)).toEqual(one);
      }),
      RUNS,
    );
  });
});
