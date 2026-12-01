import { SIREN_HIGH_HZ, SIREN_LOW_HZ } from './constants';
import type { DisplayState } from './patterns';
import { beepDurationMs, beepStartsMs } from './sound';

// AudioEngine of the Light_Window (design "AudioEngine"). Beeps are scheduled once per
// state change on the AudioContext clock, never per animation frame, so a covered window
// whose frames are paused still beeps. No import from web/src/.

/** One fixed volume for every beep (8.6). Lower than a sine would need: a sawtooth is loud. */
export const BEEP_VOLUME = 0.15;

// The slice of the Web Audio API the engine uses. A fake implements it in tests.
export interface AudioParamLike {
  value: number;
  cancelScheduledValues(startTime: number): unknown;
  setValueAtTime(value: number, startTime: number): unknown;
  linearRampToValueAtTime(value: number, endTime: number): unknown;
}
export interface AudioContextLike {
  readonly currentTime: number;
  readonly state: string;
  readonly destination: unknown;
  onstatechange: (() => void) | null;
  resume(): Promise<void>;
  createOscillator(): {
    type: string;
    frequency: AudioParamLike;
    connect(node: unknown): unknown;
    start(when?: number): void;
  };
  createGain(): { gain: AudioParamLike; connect(node: unknown): unknown };
  close?(): Promise<void>;
}

export interface AudioEngineOptions {
  /** Creates the one AudioContext, on first use. Default: the browser AudioContext. */
  createContext?: () => AudioContextLike;
  /** Wall clock in ms for the state clock. Default: performance.now. */
  nowMs?: () => number;
}

export interface AudioEngine {
  /**
   * Starts the beeps of `state`, `elapsedMs` into its sound time (default 0: from the start).
   * Call only when the Display_State changes.
   */
  setState(state: DisplayState, elapsedMs?: number): void;
  /** Silences now; the state clock keeps running. */
  mute(): void;
  /** Schedules only the beeps still ahead of the current elapsed time. */
  unmute(): void;
  /** Call from a click: resumes the context and schedules the remaining beeps. */
  unlock(): Promise<void>;
  /** True while the browser does not allow sound (Audio_Locked). */
  isLocked(): boolean;
  /** Called when the locked flag changes. Returns an unsubscribe function. */
  onLockedChange(listener: (locked: boolean) => void): () => void;
  dispose(): void;
}

type AudioWindow = {
  AudioContext?: new () => AudioContextLike;
  webkitAudioContext?: new () => AudioContextLike;
};

function contextOf(w: AudioWindow): AudioContextLike | undefined {
  const Ctor = w.AudioContext ?? w.webkitAudioContext;
  return Ctor ? new Ctor() : undefined;
}

/**
 * The Control_Room window that opened this one, when it is ours. Its document already had a click
 * (Start drill or Open virtual light), so the browser lets a context made there play at once:
 * no "Click to turn on sound" (owner change to 9.1). Null for a tab opened by hand.
 */
function openerWindow(): AudioWindow | undefined {
  try {
    const opener = window.opener as (AudioWindow & { location: Location }) | null;
    if (!opener || opener.location.origin !== window.location.origin) return undefined;
    return opener;
  } catch {
    return undefined; // another origin: not readable
  }
}

export function defaultCreateContext(): AudioContextLike {
  const opener = openerWindow();
  if (opener) {
    try {
      const ctx = contextOf(opener);
      if (ctx) return ctx;
    } catch {
      // fall back to this window's own context
    }
  }
  const own = contextOf(window as unknown as AudioWindow);
  if (!own) throw new Error('AudioContext is not available');
  return own;
}

export function createAudioEngine(options: AudioEngineOptions = {}): AudioEngine {
  const createContext = options.createContext ?? defaultCreateContext;
  const nowMs = options.nowMs ?? (() => performance.now());

  let ctx: AudioContextLike | null = null;
  let gain: AudioParamLike | null = null;
  let frequency: AudioParamLike | null = null;
  let unavailable = false;
  let state: DisplayState = 'no-data';
  let stateStartedAt = nowMs();
  let muted = false;
  let locked = true;
  const listeners = new Set<(locked: boolean) => void>();

  function setLocked(next: boolean): void {
    if (locked === next) return;
    locked = next;
    for (const l of [...listeners]) l(next);
  }

  function syncLocked(): void {
    if (ctx) setLocked(ctx.state !== 'running');
  }

  function ensure(): AudioContextLike | null {
    if (ctx) return ctx;
    if (unavailable) return null;
    try {
      const c = createContext();
      const osc = c.createOscillator();
      const g = c.createGain();
      osc.type = 'sawtooth'; // harsh, like a fire-alarm horn
      osc.frequency.value = SIREN_LOW_HZ;
      g.gain.value = 0;
      osc.connect(g);
      g.connect(c.destination);
      osc.start();
      c.onstatechange = () => {
        if (c.state === 'closed') {
          // The opener reloaded or closed and took the context with it: make a new one next time.
          if (ctx === c) {
            ctx = null;
            gain = null;
            frequency = null;
            setLocked(true);
          }
          return;
        }
        const wasLocked = locked;
        syncLocked();
        // Running again after a suspension: currentTime was frozen, so reschedule.
        if (wasLocked && !locked) schedule();
      };
      ctx = c;
      gain = g.gain;
      frequency = osc.frequency;
      syncLocked();
    } catch {
      unavailable = true; // Audio_Locked stays; the light keeps drawing (9.3).
    }
    return ctx;
  }

  function silence(): void {
    if (!ctx || !gain) return;
    gain.cancelScheduledValues(ctx.currentTime);
    gain.setValueAtTime(0, ctx.currentTime);
    frequency?.cancelScheduledValues(ctx.currentTime);
  }

  // Cancel everything, then schedule the beeps whose start is still ahead.
  function schedule(): void {
    const c = ctx;
    if (!c || !gain) return;
    silence();
    if (muted || c.state !== 'running') return;
    const elapsed = nowMs() - stateStartedAt;
    const base = c.currentTime;
    const seconds = beepDurationMs(state) / 1000;
    for (const start of beepStartsMs(state)) {
      if (start < elapsed) continue;
      const at = base + (start - elapsed) / 1000;
      gain.setValueAtTime(BEEP_VOLUME, at);
      gain.setValueAtTime(0, at + seconds);
      // One rising sweep per beep: the fire-alarm "whoop".
      frequency?.setValueAtTime(SIREN_LOW_HZ, at);
      frequency?.linearRampToValueAtTime(SIREN_HIGH_HZ, at + seconds);
    }
  }

  return {
    setState(next, elapsedMs = 0) {
      state = next;
      stateStartedAt = nowMs() - Math.max(0, elapsedMs);
      if (beepStartsMs(next).length === 0 && !ctx) return; // nothing to play, no context yet
      if (ensure()) schedule();
    },
    mute() {
      muted = true;
      silence();
    },
    unmute() {
      muted = false;
      if (ensure()) schedule();
    },
    async unlock() {
      const c = ensure();
      if (!c) return;
      try {
        await c.resume();
      } catch {
        // still locked; the button stays
      }
      syncLocked();
      schedule();
    },
    isLocked: () => locked,
    onLockedChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispose() {
      listeners.clear();
      silence();
      if (ctx) {
        ctx.onstatechange = null;
        // The context may belong to the opener: close it, or the siren outlives this window.
        void ctx.close?.().catch(() => undefined);
        ctx = null;
        gain = null;
        frequency = null;
      }
    },
  };
}
