import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import "./beacon.css";
import { BeaconLight } from "./BeaconLight";
import { createAudioEngine, type AudioEngine } from "./audio";
import type { DisplayState } from "./patterns";
import { CHANNEL_NAME, createReceiver, type DisplayState as ReceiverDisplayState } from "./receiver";
import { nextSoundClock, soundElapsedMs, type SoundClock } from "./sound-clock";

/** A call flag older than this is dropped, so a phone that died mid-call cannot keep the siren quiet. */
export const PHONE_CALL_MAX_MS = 120_000;

/**
 * True while the virtual phone is in a call (owner request: the siren drowns the Operator). The phone
 * posts `{kind:"phone-call", active}` on the Light_Channel; nothing else is read from it here.
 */
export function usePhoneCallActive(enabled = true): boolean {
  const [active, setActive] = useState(false);
  useEffect(() => {
    if (!enabled || typeof BroadcastChannel === "undefined") return undefined;
    const channel = new BroadcastChannel(CHANNEL_NAME);
    let expiry: ReturnType<typeof setTimeout> | undefined;
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const d = event.data as { kind?: unknown; active?: unknown } | null;
      if (typeof d !== "object" || d === null || d.kind !== "phone-call" || typeof d.active !== "boolean") return;
      if (expiry !== undefined) clearTimeout(expiry);
      expiry = d.active ? setTimeout(() => setActive(false), PHONE_CALL_MAX_MS) : undefined;
      setActive(d.active);
    };
    return () => {
      if (expiry !== undefined) clearTimeout(expiry);
      channel.close();
    };
  }, [enabled]);
  return active;
}

/** While sound is locked, try again this often (the opener may get its click later). */
export const UNLOCK_RETRY_MS = 2000;

/** One-line English label of a Display_State (4.2). */
export function stateLabel(state: DisplayState): string {
  switch (state) {
    case "level-0":
      return "Level 0";
    case "level-1":
      return "Level 1";
    case "level-2":
      return "Level 2";
    case "level-3":
      return "Level 3";
    case "offline":
      return "Offline";
    default:
      return "No data";
  }
}

export interface LightState {
  state: DisplayState;
  /** Epoch ms when `state` began; changes only when the state changes (design "State clock rule"). */
  stateStartedAt: number;
}

/** The one place where the receiver's DisplayState becomes the pattern's DisplayState. */
export function toPatternState(state: ReceiverDisplayState): DisplayState {
  return typeof state === "number" ? (`level-${state}` as DisplayState) : state;
}

/**
 * Display state of the window, from the receiver (5.5, 5.7). The receiver starts on
 * mount and is disposed on unmount. Before the first accepted message it reports
 * no-data and runs no timer (4.5). With `enabled` false no channel is opened.
 */
export function useLightState(enabled = true): LightState {
  const [receiver] = useState(() => createReceiver());
  const [mountedAt] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    receiver.start();
    return () => receiver.stop();
  }, [receiver, enabled]);
  const snap = useSyncExternalStore(receiver.subscribe, receiver.getSnapshot, receiver.getSnapshot);
  // A new state restarts the pattern (1.8); before any message the clock is the mount time.
  return {
    state: toPatternState(snap.state),
    stateStartedAt: snap.stateStartedAt === 0 ? mountedAt : snap.stateStartedAt,
  };
}

/** Elapsed ms since `startedAt`, refreshed on every animation frame. */
function useElapsedMs(startedAt: number): number {
  const [elapsed, setElapsed] = useState(() => Math.max(0, Date.now() - startedAt));
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      setElapsed(Math.max(0, Date.now() - startedAt));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [startedAt]);
  return elapsed;
}

export interface LightWindowPageProps {
  /** Optional override, for tests and for the receiver wiring in 4.2. */
  lightState?: LightState;
  /** Optional override of the phone call flag, for tests. */
  phoneCall?: boolean;
  /** Optional engine, for tests. Default: one real engine per window. */
  audioEngine?: AudioEngine;
}

/**
 * The Light_Window: the light, its label and a full-screen button, nothing else.
 * Outside the Control_Room sign-in guard; no providers, no session, no incident data.
 */
export function LightWindowPage({ lightState, audioEngine, phoneCall }: LightWindowPageProps) {
  const own = useLightState(lightState === undefined);
  const { state, stateStartedAt } = lightState ?? own;
  const elapsedMs = useElapsedMs(stateStartedAt);
  const label = stateLabel(state);
  const [engine] = useState<AudioEngine>(() => audioEngine ?? createAudioEngine());
  const [locked, setLocked] = useState(() => engine.isLocked());
  // Mute is in-memory only: a reload starts with it off (9.6).
  const [muted, setMuted] = useState(false);

  // Locked audio never delays the light: the engine only schedules sound (9.3).
  useEffect(() => {
    setLocked(engine.isLocked());
    const off = engine.onLockedChange(setLocked);
    return () => {
      off();
      engine.dispose();
    };
  }, [engine]);

  // Beeps follow the sound clock: a new level starts its 30 s or 60 s, a drop to offline or
  // no-data and back does not restart it (owner change to 8.5). Never on heartbeats.
  // An ack is not an input here, so it cannot stop the sound (8.7).
  const soundClock = useRef<SoundClock | undefined>(undefined);
  useEffect(() => {
    const now = Date.now();
    soundClock.current = nextSoundClock(soundClock.current, state, now);
    engine.setState(state, soundElapsedMs(soundClock.current, state, now));
  }, [engine, state]);

  // No unlock button (owner change to 9.1): the context comes from the opener, which already had a
  // click. While still locked, retry on a timer and unlock on any click or key in this window.
  useEffect(() => {
    if (!locked) return undefined;
    const unlock = () => void engine.unlock();
    const timer = window.setInterval(unlock, UNLOCK_RETRY_MS);
    window.addEventListener("pointerdown", unlock);
    window.addEventListener("keydown", unlock);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, [engine, locked]);

  // Closing the window stops the siren at once, also when its context lives in the opener.
  useEffect(() => {
    const onPageHide = () => engine.dispose();
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, [engine]);

  // Quiet = the user's Mute or a phone call. The engine is told only on a change, never on mount.
  const ownCall = usePhoneCallActive(phoneCall === undefined && lightState === undefined);
  const inCall = phoneCall ?? ownCall;
  const quiet = muted || inCall;
  const wasQuiet = useRef(quiet);
  useEffect(() => {
    if (wasQuiet.current === quiet) return;
    wasQuiet.current = quiet;
    if (quiet) engine.mute();
    else engine.unmute();
  }, [engine, quiet]);

  const toggleMute = () => setMuted(!muted);

  useEffect(() => {
    document.title = `${label} — Sirenus light`;
  }, [label]);

  useEffect(() => {
    window.focus();
  }, []);

  const toggleFullScreen = () => {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void document.documentElement.requestFullscreen?.();
    }
  };

  return (
    <main className="light-page" data-testid="light-window">
      <div className="light-page__light">
        <BeaconLight state={state} elapsedMs={elapsedMs} />
      </div>
      <p className="light-page__label" data-testid="state-label" aria-live="polite">
        {label}
      </p>
      {inCall && !muted && (
        <p className="light-page__hint" data-testid="phone-call-hint">
          Quiet during the phone call
        </p>
      )}
      {locked && (
        <p className="light-page__hint" data-testid="sound-locked-hint">
          Click anywhere to turn on sound
        </p>
      )}
      <div className="light-page__controls">
        <button type="button" className="light-page__button" data-testid="mute-button" aria-pressed={muted} onClick={toggleMute}>
          {muted ? "Unmute" : "Mute"}
        </button>
        <button type="button" className="light-page__button" data-testid="fullscreen-button" onClick={toggleFullScreen}>
          Full screen
        </button>
      </div>
    </main>
  );
}
