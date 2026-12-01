import {
  LEVEL2_ON_MS,
  LEVEL2_PERIOD_MS,
  LEVEL2_SOUND_LIMIT_MS,
  LEVEL3_ON_MS,
  LEVEL3_PERIOD_MS,
  LEVEL3_SOUND_LIMIT_MS,
} from './constants';
import type { DisplayState } from './patterns';

function starts(periodMs: number, limitMs: number): number[] {
  const out: number[] = [];
  for (let k = 0; k * periodMs < limitMs; k += 1) out.push(k * periodMs);
  return out;
}

// Built once from the same constants as patterns.ts. Each offset is the start of a
// red flash of the pattern (multiples of the flash period), so a beep and its flash
// share one clock.
const LEVEL2_BEEPS: readonly number[] = starts(LEVEL2_PERIOD_MS, LEVEL2_SOUND_LIMIT_MS);
const LEVEL3_BEEPS: readonly number[] = starts(LEVEL3_PERIOD_MS, LEVEL3_SOUND_LIMIT_MS);
const NO_BEEPS: readonly number[] = [];

/**
 * Beep start offsets, in ms after the Display_State began, for that state.
 * Level 2: every 1000 ms for the first 30 s. Level 3: every 334 ms for the first 60 s.
 * Every other state is silent. Pure, finite, no random timing; the caller restarts
 * the clock on a state change.
 */
export function beepStartsMs(state: DisplayState): readonly number[] {
  switch (state) {
    case 'level-2':
      return LEVEL2_BEEPS;
    case 'level-3':
      return LEVEL3_BEEPS;
    default:
      return NO_BEEPS;
  }
}

/**
 * Length of one beep in ms: the lit part of the red flash, so the siren sweep and the flash
 * start and end together. 0 for silent states.
 */
export function beepDurationMs(state: DisplayState): number {
  switch (state) {
    case 'level-2':
      return LEVEL2_ON_MS;
    case 'level-3':
      return LEVEL3_ON_MS;
    default:
      return 0;
  }
}
