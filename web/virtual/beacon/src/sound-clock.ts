import type { DisplayState } from './patterns';

// Sound clock of the Light_Window (owner change to 8.5). The siren sounds for the first 30 s of
// level 2 and the first 60 s of level 3. A short drop to offline or no-data (socket reconnect,
// a Control_Room tab still loading, a reload) must not restart that time, or the siren would sound
// until the incident closes. Only a new level restarts it; level 0 or 1 (incident closed) clears it.

export interface SoundClock {
  readonly level: 'level-2' | 'level-3';
  /** Epoch ms when this level began sounding. */
  readonly startedAt: number;
}

/** Pure: the clock after `state` arrives at `now`. */
export function nextSoundClock(prev: SoundClock | undefined, state: DisplayState, now: number): SoundClock | undefined {
  switch (state) {
    case 'level-2':
    case 'level-3':
      return prev?.level === state ? prev : { level: state, startedAt: now };
    case 'offline':
    case 'no-data':
      return prev; // silent, but the level keeps its clock
    default:
      return undefined;
  }
}

/** Ms of sound time already used by `state`; 0 for a state without a clock. */
export function soundElapsedMs(clock: SoundClock | undefined, state: DisplayState, now: number): number {
  return clock !== undefined && clock.level === state ? Math.max(0, now - clock.startedAt) : 0;
}
