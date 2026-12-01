// Phone_Window channel adapter and audio wiring (design "Phone_Window"). It owns the
// BroadcastChannel `sirenus-phone`, the timers, the audio elements and the audio bytes kept for
// replays, and runs the commands of the pure reducer in phone-machine.ts.
// No Socket, no request, no storage (8.8). Imports nothing from web/src/ (10.6).

import { CHANNEL_NAME, parseRelayMessage } from "./messages";
import {
  initialState,
  reduce,
  type PhoneCommand,
  type PhoneEvent,
  type PhoneState,
  type TimerName,
} from "./phone-machine";

export interface ChannelLike {
  postMessage(message: unknown): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  close(): void;
}

export interface AudioLike {
  src: string;
  loop: boolean;
  currentTime: number;
  play(): Promise<void> | void;
  pause(): void;
  addEventListener(type: "ended" | "error", listener: () => void): void;
}

export interface AdapterDeps {
  createChannel?: () => ChannelLike;
  createAudio?: () => AudioLike;
  createObjectUrl?: (blob: Blob) => string;
  revokeObjectUrl?: (url: string) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Source of the ring sound; the default is a short tone built in memory. */
  ringUrl?: () => string;
  /** Channel to the Light_Window, to quiet its siren during a call. Default: BroadcastChannel `sirenus-light`. */
  createLightChannel?: () => Pick<ChannelLike, "postMessage" | "close">;
}

/** Light_Channel name; the light reads `{kind:"phone-call", active}` from it (owner request). */
export const LIGHT_CHANNEL_NAME = "sirenus-light";

export interface PhoneAdapter {
  start(): void;
  stop(): void;
  getState(): PhoneState;
  subscribe(listener: () => void): () => void;
  dispatch(event: PhoneEvent): void;
}

/** A two-tone ring as an in-memory 16-bit mono WAV, so the page needs no asset or request. */
function buildRingBlobUrl(createObjectUrl: (blob: Blob) => string): string {
  const rate = 8000;
  const seconds = 2;
  const samples = rate * seconds;
  const buf = new ArrayBuffer(44 + samples * 2);
  const v = new DataView(buf);
  const text = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, samples * 2, true);
  for (let i = 0; i < samples; i++) {
    const t = i / rate;
    const on = t < 0.8; // 0.8 s of tone, 1.2 s of silence
    const s = on ? 0.2 * (Math.sin(2 * Math.PI * 440 * t) + Math.sin(2 * Math.PI * 480 * t)) : 0;
    v.setInt16(44 + i * 2, Math.round(s * 16000), true);
  }
  return createObjectUrl(new Blob([buf], { type: "audio/wav" }));
}

export function createPhoneAdapter(deps: AdapterDeps = {}): PhoneAdapter {
  const createChannel =
    deps.createChannel ?? (() => new BroadcastChannel(CHANNEL_NAME) as unknown as ChannelLike);
  const createAudio = deps.createAudio ?? (() => new Audio() as unknown as AudioLike);
  const createObjectUrl = deps.createObjectUrl ?? ((b: Blob) => URL.createObjectURL(b));
  const revokeObjectUrl = deps.revokeObjectUrl ?? ((u: string) => URL.revokeObjectURL(u));
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));

  const createLightChannel =
    deps.createLightChannel ??
    (() =>
      typeof BroadcastChannel === "undefined"
        ? undefined
        : (new BroadcastChannel(LIGHT_CHANNEL_NAME) as unknown as Pick<ChannelLike, "postMessage" | "close">));

  let state: PhoneState = initialState;
  let lightChannel: Pick<ChannelLike, "postMessage" | "close"> | undefined;
  /** Last call flag told to the light; the siren goes quiet while it is true. */
  let toldInCall = false;

  // The siren drowns the Operator: tell the light when a call is on and when it ends.
  function tellLight(inCall: boolean): void {
    if (inCall === toldInCall) return;
    toldInCall = inCall;
    try {
      lightChannel?.postMessage({ kind: "phone-call", active: inCall });
    } catch {
      // closed channel: nothing to tell
    }
  }
  const listeners = new Set<() => void>();
  const timers = new Map<TimerName, unknown>();
  let channel: ChannelLike | undefined;
  let ring: AudioLike | undefined;
  let ringUrl: string | undefined;
  let ringTried = false;
  let voice: AudioLike | undefined;
  let voiceActive = false;
  /** The Call_Audio bytes of the current call, kept so a replay needs no new request. */
  let audioBlob: Blob | undefined;
  let audioUrl: string | undefined;

  function dispatch(event: PhoneEvent): void {
    const step = reduce(state, event);
    const changed = step.state !== state;
    state = step.state;
    for (const command of step.commands) run(command);
    tellLight(state.screen === "in_call");
    if (changed) listeners.forEach((l) => l());
  }

  function releaseAudio(): void {
    voiceActive = false;
    voice?.pause();
    if (audioUrl !== undefined) revokeObjectUrl(audioUrl);
    audioUrl = undefined;
    audioBlob = undefined;
  }

  function playVoice(): void {
    if (voice === undefined) return;
    voice.currentTime = 0;
    try {
      const p = voice.play();
      if (p !== undefined) p.catch(() => voiceActive && dispatch({ type: "audio-error" }));
    } catch {
      dispatch({ type: "audio-error" });
    }
  }

  function ensureVoice(): AudioLike {
    if (voice === undefined) {
      voice = createAudio();
      voice.addEventListener("ended", () => voiceActive && dispatch({ type: "audio-ended" }));
      voice.addEventListener("error", () => voiceActive && dispatch({ type: "audio-error" }));
    }
    return voice;
  }

  function run(command: PhoneCommand): void {
    switch (command.type) {
      case "play-ring": {
        // Tried once per ring; a refusal by the browser is skipped silently (3.6).
        try {
          ring ??= createAudio();
          ringUrl ??= deps.ringUrl !== undefined ? deps.ringUrl() : buildRingBlobUrl(createObjectUrl);
          ring.src = ringUrl;
          ring.loop = true;
          ringTried = true;
          const p = ring.play();
          if (p !== undefined) p.catch(() => undefined);
        } catch {
          /* no ring sound */
        }
        return;
      }
      case "stop-ring":
        if (ringTried) {
          try {
            ring?.pause();
          } catch {
            /* ignore */
          }
        }
        return;
      case "play-audio": {
        releaseAudio();
        audioBlob = new Blob([command.bytes], { type: command.mime });
        audioUrl = createObjectUrl(audioBlob);
        const el = ensureVoice();
        el.src = audioUrl;
        voiceActive = true;
        playVoice();
        return;
      }
      case "replay-audio":
        if (audioBlob !== undefined) {
          voiceActive = true;
          playVoice();
        }
        return;
      case "stop-audio":
        releaseAudio();
        return;
      case "arm": {
        const old = timers.get(command.timer);
        if (old !== undefined) clearTimer(old);
        const name = command.timer;
        timers.set(
          name,
          setTimer(() => {
            timers.delete(name);
            dispatch({ type: "timer", timer: name });
          }, command.ms),
        );
        return;
      }
      case "clear": {
        const h = timers.get(command.timer);
        if (h !== undefined) clearTimer(h);
        timers.delete(command.timer);
        return;
      }
      case "post":
        channel?.postMessage(command.message);
        return;
    }
  }

  // Closing the window tells the Control_Room, so it can ask the user to keep the phone open.
  // A reload also sends it; the hello on load clears the reminder again. Not a pinned relay
  // message: the relay ignores it.
  const onPageHide = () => {
    tellLight(false);
    channel?.postMessage({ kind: "bye" });
  };

  return {
    start() {
      if (channel !== undefined) return;
      if (typeof window !== "undefined") window.addEventListener("pagehide", onPageHide);
      lightChannel = createLightChannel();
      channel = createChannel();
      channel.onmessage = (e) => {
        const message = parseRelayMessage(e.data); // unknown shapes: ignored, no reply (8.7)
        if (message !== undefined) dispatch({ type: "message", message });
      };
      dispatch({ type: "load" }); // hello on load (7.1)
    },
    stop() {
      if (typeof window !== "undefined") window.removeEventListener("pagehide", onPageHide);
      tellLight(false);
      lightChannel?.close();
      lightChannel = undefined;
      timers.forEach((h) => clearTimer(h));
      timers.clear();
      releaseAudio();
      ring?.pause();
      if (ringUrl !== undefined && deps.ringUrl === undefined) revokeObjectUrl(ringUrl);
      // The adapter is a module singleton and StrictMode runs start, stop, start: forget the revoked
      // URL and the element so the next start builds fresh ones.
      ringUrl = undefined;
      ring = undefined;
      ringTried = false;
      if (channel !== undefined) {
        channel.onmessage = null;
        channel.close();
        channel = undefined;
      }
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dispatch,
  };
}
