import fc from 'fast-check';
import { describe, it } from 'vitest';
import { patternAt } from '../../src/patterns';

const WINDOW_MS = 1000;
const MAX_FLASHES = 3;

/** A rising edge at integer ms t: lit at t and dark at t - 1. The state start (t = 0) counts as one. */
function isRisingEdge(t: number): boolean {
  if (patternAt('level-3', t).intensity <= 0) return false;
  return t === 0 || patternAt('level-3', t - 1).intensity <= 0;
}

describe('Level 3 flash cap', () => {
  // Feature: virtual-light, Property 2
  it('has at most 3 rising edges in any one-second window', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 10 * 60_000 }), (startMs) => {
        let edges = 0;
        for (let t = startMs; t < startMs + WINDOW_MS; t += 1) {
          if (isRisingEdge(t)) edges += 1;
        }
        return edges <= MAX_FLASHES;
      }),
      { numRuns: 200 },
    );
  });
});
