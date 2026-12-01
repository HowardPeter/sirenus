import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { LEVEL3_SOUND_LIMIT_MS } from '../../src/constants';
import type { DisplayState } from '../../src/patterns';
import { nextSoundClock, soundElapsedMs, type SoundClock } from '../../src/sound-clock';

describe('sound clock (owner change to 8.5)', () => {
  it('drops to offline or no-data never give level 3 more than 60 s of sound', () => {
    fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.constantFrom<DisplayState>('level-3', 'offline', 'no-data'), fc.integer({ min: 1, max: 20_000 })), {
          minLength: 1,
          maxLength: 40,
        }),
        (steps) => {
          let clock: SoundClock | undefined;
          let now = 0;
          let sounding = 0;
          for (const [state, holdMs] of steps) {
            clock = nextSoundClock(clock, state, now);
            if (state === 'level-3') {
              const left = Math.max(0, LEVEL3_SOUND_LIMIT_MS - soundElapsedMs(clock, state, now));
              sounding += Math.min(left, holdMs);
            }
            now += holdMs;
          }
          return sounding <= LEVEL3_SOUND_LIMIT_MS;
        },
      ),
      { numRuns: 300 },
    );
  });

  it('a new level restarts the clock and level 0 or 1 clears it', () => {
    const a = nextSoundClock(undefined, 'level-2', 0);
    expect(a).toEqual({ level: 'level-2', startedAt: 0 });
    const b = nextSoundClock(a, 'level-3', 5000);
    expect(b).toEqual({ level: 'level-3', startedAt: 5000 });
    expect(nextSoundClock(b, 'level-0', 9000)).toBeUndefined();
    expect(soundElapsedMs(b, 'offline', 9000)).toBe(0);
    expect(soundElapsedMs(b, 'level-3', 9000)).toBe(4000);
  });
});
