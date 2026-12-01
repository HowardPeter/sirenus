/**
 * Scenario intro player (owner request; brief m8-drill-web "If time allows" 2, not in the
 * control-room-drill spec). Plays the Drill_API intro audio once after a successful start. The
 * Start click gives the page its user activation, so the browser lets it play. One at a time: a
 * new intro stops the old one. A failure is silent; the drill does not depend on it.
 */

/** Intro speed: 30 % slower than Polly's normal rate (owner request). Pitch is kept by the browser. */
export const INTRO_PLAYBACK_RATE = 0.85;

export interface IntroAudioElement {
  src: string;
  playbackRate: number;
  play(): Promise<void> | void;
  pause(): void;
  addEventListener(type: "ended" | "error", listener: () => void): void;
}

export interface IntroPlayerDeps {
  readonly createAudio?: () => IntroAudioElement;
  readonly createObjectUrl?: (blob: Blob) => string;
  readonly revokeObjectUrl?: (url: string) => void;
}

export interface IntroPlayer {
  play(blob: Blob): void;
  stop(): void;
  isPlaying(): boolean;
  subscribe(listener: () => void): () => void;
}

export function createIntroPlayer(deps: IntroPlayerDeps = {}): IntroPlayer {
  const createAudio = deps.createAudio ?? (() => new Audio() as unknown as IntroAudioElement);
  const createObjectUrl = deps.createObjectUrl ?? ((b: Blob) => URL.createObjectURL(b));
  const revokeObjectUrl = deps.revokeObjectUrl ?? ((u: string) => URL.revokeObjectURL(u));
  const listeners = new Set<() => void>();
  let current: { audio: IntroAudioElement; url: string } | undefined;

  const emit = () => listeners.forEach((l) => l());

  const finish = (which: typeof current) => {
    if (which === undefined || which !== current) return;
    current = undefined;
    which.audio.pause();
    revokeObjectUrl(which.url);
    emit();
  };

  return {
    play(blob) {
      finish(current);
      const url = createObjectUrl(blob);
      const audio = createAudio();
      const mine = { audio, url };
      current = mine;
      audio.addEventListener("ended", () => finish(mine));
      audio.addEventListener("error", () => finish(mine));
      audio.src = url;
      audio.playbackRate = INTRO_PLAYBACK_RATE;
      emit();
      try {
        const p = audio.play();
        if (p !== undefined) p.catch(() => finish(mine)); // blocked by the browser: stay silent
      } catch {
        finish(mine);
      }
    },
    stop: () => finish(current),
    isPlaying: () => current !== undefined,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The one player of the Control_Room tab. */
export const introPlayer = createIntroPlayer();
