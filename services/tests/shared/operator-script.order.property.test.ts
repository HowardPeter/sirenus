import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  buildScript,
  escapeSsml,
  KEY_MENU_SENTENCE,
  OPENING_SENTENCE,
  PRIMARY_UNANSWERED_SENTENCE,
  type ScriptInput,
} from "../../shared/operator-script";

// Feature: voice-operator, Property 10: Opening, order, key menu and the unanswered-primary sentence only for tier 2

const NUM_RUNS = 100;

const text = fc.string({ minLength: 1, maxLength: 60 }).filter((s) => !s.includes("\n") && s.trim() !== "");

const inputArb: fc.Arbitrary<ScriptInput> = fc.record({
  level: fc.constantFrom(0, 1, 2, 3) as fc.Arbitrary<0 | 1 | 2 | 3>,
  summary: text,
  elapsedSeconds: fc.integer({ min: 0, max: 100_000 }),
  tier: fc.constantFrom(1, 2) as fc.Arbitrary<1 | 2>,
  onCallName: text,
});

/** Splits the Script into its spoken sentences (escaped text never contains `<`). */
function sentences(script: string): string[] {
  expect(script.startsWith("<speak>")).toBe(true);
  expect(script.endsWith("</speak>")).toBe(true);
  const out: string[] = [];
  for (const m of script.matchAll(/<prosody rate="slow">([^<]*)<\/prosody>/g)) out.push(m[1] ?? "");
  return out;
}

describe("Feature: voice-operator, Property 10", () => {
  it("starts with the opening sentence and ends with the key menu", () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const s = sentences(buildScript(input));
        expect(s[0]).toBe(OPENING_SENTENCE);
        expect(s[s.length - 1]).toBe(KEY_MENU_SENTENCE);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("keeps the spoken order: caller, name, [primary unanswered], level, summary, elapsed, key menu", () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const s = sentences(buildScript(input));
        const expected = [
          OPENING_SENTENCE,
          `Calling ${escapeSsml(input.onCallName)}.`,
          ...(input.tier === 2 ? [PRIMARY_UNANSWERED_SENTENCE] : []),
          expect.stringMatching(/^Incident level (zero|one|two|three)\.$/),
          `${escapeSsml(input.summary)}.`,
          expect.stringMatching(/^The alarm fired (less than a minute|\d+ minutes?) ago\.$/),
          KEY_MENU_SENTENCE,
        ];
        expect(s).toEqual(expected);
      }),
      { numRuns: NUM_RUNS },
    );
  });

  it("says the primary did not answer if and only if the tier is 2, right after the name", () => {
    fc.assert(
      fc.property(inputArb, (input) => {
        const s = sentences(buildScript(input));
        const idx = s.indexOf(PRIMARY_UNANSWERED_SENTENCE);
        const nameIdx = s.indexOf(`Calling ${escapeSsml(input.onCallName)}.`);
        if (input.tier === 2) {
          expect(idx).toBe(nameIdx + 1);
        } else {
          expect(idx).toBe(-1);
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
