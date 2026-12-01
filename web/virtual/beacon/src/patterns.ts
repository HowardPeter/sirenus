import {
  LEVEL1_BREATHE_PERIOD_MS,
  LEVEL1_MIN_INTENSITY,
  LEVEL2_ON_MS,
  LEVEL2_PERIOD_MS,
  LEVEL3_ON_MS,
  LEVEL3_PERIOD_MS,
  NO_DATA_INTENSITY,
  NO_DATA_ON_MS,
  NO_DATA_PERIOD_MS,
  OFFLINE_ON_MS,
  OFFLINE_PERIOD_MS,
} from './constants';

export type DisplayState = 'level-0' | 'level-1' | 'level-2' | 'level-3' | 'no-data' | 'offline';

export const DISPLAY_STATES: readonly DisplayState[] = [
  'level-0',
  'level-1',
  'level-2',
  'level-3',
  'no-data',
  'offline',
];

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface PatternFrame {
  color: Rgb;
  /** 0 (dark) to 1 (full). */
  intensity: number;
}

export const GREEN: Rgb = { r: 0, g: 200, b: 83 };
export const YELLOW: Rgb = { r: 255, g: 193, b: 7 };
export const RED: Rgb = { r: 255, g: 23, b: 68 };
export const WHITE: Rgb = { r: 255, g: 255, b: 255 };
export const BLUE: Rgb = { r: 41, g: 121, b: 255 };

function blink(elapsedMs: number, periodMs: number, onMs: number): number {
  return elapsedMs % periodMs < onMs ? 1 : 0;
}

/** Integer triangle wave, 0 at the period start, 1 at the half period. */
function triangle(elapsedMs: number, periodMs: number): number {
  const half = periodMs / 2;
  const phase = elapsedMs % periodMs;
  return (phase < half ? phase : periodMs - phase) / half;
}

/**
 * Colour and intensity of a Display_State `elapsedMs` after that state began.
 * Pure, no random timing. The caller restarts the clock when the state changes.
 */
export function patternAt(state: DisplayState, elapsedMs: number): PatternFrame {
  const t = Number.isFinite(elapsedMs) && elapsedMs > 0 ? Math.floor(elapsedMs) : 0;
  switch (state) {
    case 'level-0':
      return { color: GREEN, intensity: 1 };
    case 'level-1':
      return {
        color: YELLOW,
        intensity:
          LEVEL1_MIN_INTENSITY +
          (1 - LEVEL1_MIN_INTENSITY) * triangle(t, LEVEL1_BREATHE_PERIOD_MS),
      };
    case 'level-2':
      return { color: RED, intensity: blink(t, LEVEL2_PERIOD_MS, LEVEL2_ON_MS) };
    case 'level-3':
      return { color: RED, intensity: blink(t, LEVEL3_PERIOD_MS, LEVEL3_ON_MS) };
    case 'no-data':
      return {
        color: WHITE,
        intensity: NO_DATA_INTENSITY * blink(t, NO_DATA_PERIOD_MS, NO_DATA_ON_MS),
      };
    case 'offline':
      return { color: BLUE, intensity: blink(t, OFFLINE_PERIOD_MS, OFFLINE_ON_MS) };
  }
}
