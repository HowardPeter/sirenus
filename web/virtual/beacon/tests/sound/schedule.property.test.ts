import fc from 'fast-check';
import { describe, it } from 'vitest';
import {
  LEVEL2_PERIOD_MS,
  LEVEL2_SOUND_LIMIT_MS,
  LEVEL3_PERIOD_MS,
  LEVEL3_SOUND_LIMIT_MS,
} from '../../src/constants';
import { DISPLAY_STATES, patternAt, RED, type DisplayState } from '../../src/patterns';
import { beepDurationMs, beepStartsMs } from '../../src/sound';

const stateArb = fc.constantFrom<DisplayState>(...DISPLAY_STATES);
const loudStateArb = fc.constantFrom<'level-2' | 'level-3'>('level-2', 'level-3');
const LIMITS = {
  'level-2': { period: LEVEL2_PERIOD_MS, limit: LEVEL2_SOUND_LIMIT_MS },
  'level-3': { period: LEVEL3_PERIOD_MS, limit: LEVEL3_SOUND_LIMIT_MS },
} as const;

/** True when a beep is sounding `elapsedMs` after the state began. */
function soundingAt(state: DisplayState, elapsedMs: number): boolean {
  return beepStartsMs(state).some((s) => elapsedMs >= s && elapsedMs < s + beepDurationMs(state));
}

function isRedFlashStart(state: DisplayState, t: number): boolean {
  const now = patternAt(state, t);
  const isRed = now.color.r === RED.r && now.color.g === RED.g && now.color.b === RED.b;
  return isRed && now.intensity > 0 && (t === 0 || patternAt(state, t - 1).intensity <= 0);
}

describe('Sound follows the light clock', () => {
  // Feature: virtual-light, Property 3
  it('is silent in every state except levels 2 and 3, at any elapsed time (8.1)', () => {
    fc.assert(
      fc.property(
        stateArb.filter((s) => s !== 'level-2' && s !== 'level-3'),
        fc.integer({ min: 0, max: 10 * 60_000 }),
        (state, elapsed) => beepStartsMs(state).length === 0 && !soundingAt(state, elapsed),
      ),
      { numRuns: 200 },
    );
  });

  // Feature: virtual-light, Property 3
  it('beeps only inside the 30 s and 60 s limits, one per period (8.2, 8.3)', () => {
    fc.assert(
      fc.property(loudStateArb, fc.integer({ min: 0, max: 10 * 60_000 }), (state, elapsed) => {
        const { period, limit } = LIMITS[state];
        const starts = beepStartsMs(state);
        const expectedCount = Math.ceil(limit / period);
        const spaced = starts.every((s, i) => s === i * period && s >= 0 && s < limit);
        // Beep start slots stay inside the limit; nothing sounds once the last beep ends.
        const lastEnd = (starts[starts.length - 1] ?? 0) + beepDurationMs(state);
        const silentAfter = elapsed < lastEnd || !soundingAt(state, elapsed);
        const noBeepStartsAfterLimit = !starts.some((s) => s >= limit);
        return starts.length === expectedCount && spaced && silentAfter && noBeepStartsAfterLimit;
      }),
      { numRuns: 200 },
    );
  });

  // Feature: virtual-light, Property 3
  it('starts every beep at a red flash start of patternAt, on the same clock (8.4, 8.8)', () => {
    fc.assert(
      fc.property(loudStateArb, fc.nat(), (state, pick) => {
        const starts = beepStartsMs(state);
        const s = starts[pick % starts.length] ?? 0;
        const lit = patternAt(state, s).intensity > 0;
        // The whole beep falls inside the lit part of the flash.
        const flashCoversBeep = patternAt(state, s + beepDurationMs(state) - 1).intensity > 0;
        return isRedFlashStart(state, s) && lit && flashCoversBeep;
      }),
      { numRuns: 200 },
    );
  });

  // Feature: virtual-light, Property 3
  it('restarts at zero on a state change and is a pure function of the state (8.5, 8.8)', () => {
    fc.assert(
      fc.property(stateArb, stateArb, (previous, next) => {
        const before = [...beepStartsMs(next)];
        beepStartsMs(previous); // earlier states leave no residue
        const after = [...beepStartsMs(next)];
        const startsAtZero = next !== 'level-2' && next !== 'level-3' ? after.length === 0 : after[0] === 0;
        return JSON.stringify(before) === JSON.stringify(after) && startsAtZero;
      }),
      { numRuns: 200 },
    );
  });
});
