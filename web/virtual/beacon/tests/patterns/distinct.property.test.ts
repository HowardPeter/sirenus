import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DISPLAY_STATES, GREEN, patternAt, type DisplayState, type PatternFrame } from '../../src/patterns';

// Feature: virtual-light, Property 1: Every state pair is distinct
// **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8, 2.1**

/** Common multiple of every pattern period (1000, 334, 3000, 4000), sampled each ms. */
const CYCLE_MS = 12_000 * 167;
const SAMPLE_STEP_MS = 1;

const sameFrame = (a: PatternFrame, b: PatternFrame): boolean =>
  a.intensity === b.intensity &&
  a.color.r === b.color.r &&
  a.color.g === b.color.g &&
  a.color.b === b.color.b;

const stateArb = fc.constantFrom<DisplayState>(...DISPLAY_STATES);
const distinctPairArb = fc
  .tuple(stateArb, stateArb)
  .filter(([a, b]) => a !== b);
const elapsedArb = fc.nat({ max: 10 * 60_000 });

describe('Feature: virtual-light, Property 1: every state pair is distinct', () => {
  it('differs in colour or intensity-over-time for every pair of distinct states', () => {
    fc.assert(
      fc.property(distinctPairArb, ([a, b]) => {
        let differs = false;
        for (let t = 0; t < CYCLE_MS && !differs; t += SAMPLE_STEP_MS) {
          differs = !sameFrame(patternAt(a, t), patternAt(b, t));
        }
        expect(differs).toBe(true);
      }),
      { numRuns: 100 },
    );
  });

  it('covers all 15 pairs exhaustively', () => {
    for (const a of DISPLAY_STATES) {
      for (const b of DISPLAY_STATES) {
        if (a >= b) continue;
        const differs = Array.from({ length: 12_000 }, (_, t) => t).some(
          (t) => !sameFrame(patternAt(a, t), patternAt(b, t)),
        );
        expect(differs, `${a} vs ${b}`).toBe(true);
      }
    }
  });

  it('never returns the level 0 green for no-data or offline at any time', () => {
    fc.assert(
      fc.property(fc.constantFrom<DisplayState>('no-data', 'offline'), elapsedArb, (state, t) => {
        const { color } = patternAt(state, t);
        expect(color).not.toEqual(GREEN);
      }),
      { numRuns: 100 },
    );
  });

  it('shows steady green at level 0 at any time', () => {
    fc.assert(
      fc.property(elapsedArb, (t) => {
        expect(patternAt('level-0', t)).toEqual({ color: GREEN, intensity: 1 });
      }),
      { numRuns: 100 },
    );
  });
});
