import { describe, expect, it } from 'vitest';
import {
  createAudioEngine,
  defaultCreateContext,
  BEEP_VOLUME,
  type AudioContextLike,
} from '../../src/audio';
import { SIREN_HIGH_HZ, SIREN_LOW_HZ } from '../../src/constants';
import { beepDurationMs, beepStartsMs } from '../../src/sound';

type GainCall =
  | { op: 'cancel'; time: number }
  | { op: 'set'; time: number; value: number };

// Fake AudioContext: records every gain call and the oscillator frequency.
function makeFake(initial: 'running' | 'suspended' = 'running') {
  const calls: GainCall[] = [];
  const fake = {
    currentTime: 10,
    state: initial as string,
    destination: {},
    onstatechange: null as (() => void) | null,
    created: 0,
    frequency: 0,
    sweeps: [] as { op: 'set' | 'ramp' | 'cancel'; time: number; value?: number }[],
    resumeCalls: 0,
    closeCalls: 0,
    async close() {
      fake.closeCalls += 1;
      fake.state = 'closed';
    },
    async resume() {
      fake.resumeCalls += 1;
      fake.state = 'running';
      fake.onstatechange?.();
    },
    createOscillator() {
      fake.created += 1;
      const osc = {
        type: '',
        frequency: {
          set value(v: number) {
            fake.frequency = v;
          },
          get value() {
            return fake.frequency;
          },
          cancelScheduledValues: (time: number) => fake.sweeps.push({ op: 'cancel', time }),
          setValueAtTime: (value: number, time: number) => fake.sweeps.push({ op: 'set', time, value }),
          linearRampToValueAtTime: (value: number, time: number) => fake.sweeps.push({ op: 'ramp', time, value }),
        },
        connect: () => undefined,
        start: () => undefined,
      };
      return osc;
    },
    createGain() {
      return {
        gain: {
          value: 0,
          cancelScheduledValues: (time: number) => calls.push({ op: 'cancel', time }),
          setValueAtTime: (value: number, time: number) => calls.push({ op: 'set', time, value }),
          linearRampToValueAtTime: () => undefined,
        },
        connect: () => undefined,
      };
    },
  };
  return { fake, calls, ctx: fake as unknown as AudioContextLike };
}

function setup(initial: 'running' | 'suspended' = 'running') {
  const f = makeFake(initial);
  let now = 0;
  let contexts = 0;
  const engine = createAudioEngine({
    createContext: () => {
      contexts += 1;
      return f.ctx;
    },
    nowMs: () => now,
  });
  return {
    ...f,
    engine,
    setNow: (ms: number) => {
      now = ms;
    },
    contexts: () => contexts,
  };
}

const sets = (calls: GainCall[]) => calls.filter((c) => c.op === 'set') as Extract<GainCall, { op: 'set' }>[];

describe('AudioEngine', () => {
  it('schedules all level 2 beeps once per state change on the context clock', () => {
    const s = setup();
    s.engine.setState('level-2');
    const starts = beepStartsMs('level-2');
    const loud = sets(s.calls).filter((c) => c.value === BEEP_VOLUME);
    expect(loud).toHaveLength(starts.length);
    expect(loud.map((c) => c.time)).toEqual(starts.map((ms) => 10 + ms / 1000));
    // each beep ends with gain 0 when its red flash ends
    const ends = sets(s.calls).filter((c) => c.value === 0 && c.time > 10);
    expect(ends.map((c) => c.time)).toEqual(starts.map((ms) => 10 + (ms + beepDurationMs('level-2')) / 1000));
    expect(s.contexts()).toBe(1);
  });

  it('makes no gain call when time passes without a state change', () => {
    const s = setup();
    s.engine.setState('level-3');
    const before = s.calls.length;
    for (let ms = 16; ms < 3000; ms += 16) s.setNow(ms);
    expect(s.calls).toHaveLength(before);
  });

  it('cancels and sets gain 0 first on every state change', () => {
    const s = setup();
    s.engine.setState('level-2');
    s.calls.length = 0;
    s.engine.setState('level-3');
    expect(s.calls[0]).toEqual({ op: 'cancel', time: 10 });
    expect(s.calls[1]).toEqual({ op: 'set', time: 10, value: 0 });
    s.calls.length = 0;
    s.engine.setState('level-1');
    expect(s.calls).toEqual([
      { op: 'cancel', time: 10 },
      { op: 'set', time: 10, value: 0 },
    ]);
  });

  it('restarts the beeps from zero on a state change', () => {
    const s = setup();
    s.engine.setState('level-2');
    s.setNow(7000);
    s.calls.length = 0;
    s.engine.setState('level-3');
    const first = sets(s.calls).find((c) => c.value === BEEP_VOLUME);
    expect(first?.time).toBe(10);
  });

  it('Mute cancels and sets gain 0 and schedules nothing', () => {
    const s = setup();
    s.engine.setState('level-2');
    s.calls.length = 0;
    s.engine.mute();
    expect(s.calls).toEqual([
      { op: 'cancel', time: 10 },
      { op: 'set', time: 10, value: 0 },
    ]);
  });

  it('keeps silent on a state change while muted', () => {
    const s = setup();
    s.engine.setState('level-2');
    s.engine.mute();
    s.calls.length = 0;
    s.engine.setState('level-3');
    expect(sets(s.calls).filter((c) => c.value === BEEP_VOLUME)).toHaveLength(0);
  });

  it('Unmute schedules only the beeps still ahead of the elapsed time', () => {
    const s = setup();
    s.engine.setState('level-2');
    s.engine.mute();
    s.setNow(5500);
    s.calls.length = 0;
    s.engine.unmute();
    const loud = sets(s.calls).filter((c) => c.value === BEEP_VOLUME);
    const remaining = beepStartsMs('level-2').filter((ms) => ms >= 5500);
    expect(loud.map((c) => c.time)).toEqual(remaining.map((ms) => 10 + (ms - 5500) / 1000));
    expect(loud[0]!.time).toBeCloseTo(10.5);
  });

  it('Unmute after the beeps ended schedules none', () => {
    const s = setup();
    s.engine.setState('level-2');
    s.engine.mute();
    s.setNow(31_000);
    s.calls.length = 0;
    s.engine.unmute();
    expect(sets(s.calls).filter((c) => c.value === BEEP_VOLUME)).toHaveLength(0);
  });

  it('sweeps the siren up from low to high over each beep', () => {
    const s = setup();
    s.engine.setState('level-3');
    const dur = beepDurationMs('level-3') / 1000;
    const ups = s.fake.sweeps.filter((c) => c.op === 'set');
    const ramps = s.fake.sweeps.filter((c) => c.op === 'ramp');
    expect(ups).toHaveLength(beepStartsMs('level-3').length);
    expect(ups.every((c) => c.value === SIREN_LOW_HZ)).toBe(true);
    expect(ramps.every((c) => c.value === SIREN_HIGH_HZ)).toBe(true);
    expect(ramps[0]!.time).toBeCloseTo(10 + dur);
  });

  it('uses one oscillator and one context for all states', () => {
    const s = setup();
    s.engine.setState('level-2');
    s.engine.setState('level-3');
    s.engine.mute();
    s.engine.unmute();
    expect(s.fake.created).toBe(1);
    expect(s.fake.frequency).toBe(SIREN_LOW_HZ);
    expect(s.contexts()).toBe(1);
    expect(new Set(sets(s.calls).map((c) => c.value))).toEqual(new Set([0, BEEP_VOLUME]));
  });

  it('creates no context for a silent state before any sound is needed', () => {
    const s = setup();
    s.engine.setState('level-1');
    expect(s.contexts()).toBe(0);
  });

  it('shows the lock state while the context is suspended and schedules nothing', () => {
    const s = setup('suspended');
    const seen: boolean[] = [];
    s.engine.onLockedChange((l) => seen.push(l));
    expect(s.engine.isLocked()).toBe(true);
    s.engine.setState('level-2');
    expect(s.engine.isLocked()).toBe(true);
    expect(sets(s.calls).filter((c) => c.value === BEEP_VOLUME)).toHaveLength(0);
    expect(seen).toEqual([]);
  });

  it('resumes on click, clears the lock and schedules the beeps', async () => {
    const s = setup('suspended');
    const seen: boolean[] = [];
    s.engine.onLockedChange((l) => seen.push(l));
    s.engine.setState('level-2');
    await s.engine.unlock();
    expect(s.fake.resumeCalls).toBe(1);
    expect(s.engine.isLocked()).toBe(false);
    expect(seen).toEqual([false]);
    expect(sets(s.calls).some((c) => c.value === BEEP_VOLUME)).toBe(true);
  });

  it('reports locked again when the context is suspended later', () => {
    const s = setup();
    s.engine.setState('level-2');
    expect(s.engine.isLocked()).toBe(false);
    s.fake.state = 'suspended';
    s.fake.onstatechange?.();
    expect(s.engine.isLocked()).toBe(true);
  });

  it('stays locked and does not throw when no AudioContext can be created', async () => {
    const engine = createAudioEngine({
      createContext: () => {
        throw new Error('none');
      },
      nowMs: () => 0,
    });
    engine.setState('level-2');
    await engine.unlock();
    expect(engine.isLocked()).toBe(true);
  });

  it('closes its context on dispose, so a context owned by the opener stops too', () => {
    const s = setup();
    s.engine.setState('level-3');
    s.engine.dispose();
    expect(s.fake.closeCalls).toBe(1);
  });

  it('makes a new context after the old one was closed (opener reloaded)', () => {
    const s = setup();
    s.engine.setState('level-3');
    s.fake.state = 'closed';
    s.fake.onstatechange?.();
    expect(s.engine.isLocked()).toBe(true);
    s.fake.state = 'running';
    s.engine.setState('level-2');
    expect(s.contexts()).toBe(2);
  });
});

describe('defaultCreateContext', () => {
  it('builds the context from the same-origin opener when there is one', () => {
    const made: string[] = [];
    class OpenerCtx {
      constructor() {
        made.push('opener');
      }
    }
    class OwnCtx {
      constructor() {
        made.push('own');
      }
    }
    const w = window as unknown as Record<string, unknown>;
    const saved = { opener: window.opener, AudioContext: w.AudioContext };
    try {
      w.AudioContext = OwnCtx;
      Object.defineProperty(window, 'opener', {
        configurable: true,
        value: { AudioContext: OpenerCtx, location: { origin: window.location.origin } },
      });
      defaultCreateContext();
      expect(made).toEqual(['opener']);
      Object.defineProperty(window, 'opener', { configurable: true, value: null });
      defaultCreateContext();
      expect(made).toEqual(['opener', 'own']);
    } finally {
      Object.defineProperty(window, 'opener', { configurable: true, value: saved.opener });
      w.AudioContext = saved.AudioContext;
    }
  });
});
