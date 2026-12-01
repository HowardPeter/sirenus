// Light_Channel receiver of the Light_Window (design "Receiver").
// Imports nothing from web/src/ (10.2). Holds only the Display_State it receives (6.4).

export type Level = 0 | 1 | 2 | 3;

/** One of level 0..3, no-data, offline. Same values as the Control_Room sends. */
export type DisplayState = Level | "no-data" | "offline";

export const CHANNEL_NAME = "sirenus-light";

/** No accepted State_Message for this long shows offline (5.6). */
export const OFFLINE_AFTER_MS = 15_000;

export interface StateMessage {
  readonly state: DisplayState;
  readonly sentAt: number;
}

export interface ReceiverSnapshot {
  readonly state: DisplayState;
  /** Epoch ms when `state` began; the pattern and sound clock. 0 before the first message. */
  readonly stateStartedAt: number;
}

/** The part of `BroadcastChannel` the receiver uses. */
export interface ChannelLike {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
}

export interface ReceiverOptions {
  readonly channel?: ChannelLike;
  readonly now?: () => number;
}

export interface Receiver {
  getSnapshot(): ReceiverSnapshot;
  subscribe(listener: () => void): () => void;
  /** Posts the Hello_Message (5.3) and starts listening. */
  start(): void;
  /** Stops listening, clears the timer and closes the channel. */
  stop(): void;
}

const STATE_KEYS = ["kind", "state", "level", "sentAt"];

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((k) => allowed.includes(k));
}

/** Shape guard for a State_Message (6.1, 6.3). Returns undefined for anything else. */
export function parseStateMessage(data: unknown): StateMessage | undefined {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return undefined;
  const m = data as Record<string, unknown>;
  if (m.kind !== "light-state" || !hasOnlyKeys(m, STATE_KEYS)) return undefined;
  if (typeof m.sentAt !== "number" || !Number.isFinite(m.sentAt)) return undefined;
  if (m.state === "no-data" || m.state === "offline") {
    if ("level" in m) return undefined;
    return { state: m.state, sentAt: m.sentAt };
  }
  if (m.state === "level") {
    const level = m.level;
    if (level !== 0 && level !== 1 && level !== 2 && level !== 3) return undefined;
    return { state: level, sentAt: m.sentAt };
  }
  return undefined;
}

export function createReceiver(options: ReceiverOptions = {}): Receiver {
  const now = options.now ?? (() => Date.now());
  const listeners = new Set<() => void>();
  let channel: ChannelLike | undefined = options.channel;
  let snapshot: ReceiverSnapshot = { state: "no-data", stateStartedAt: 0 };
  let appliedSentAt: number | undefined; // undefined until the first accepted message
  let silent = false; // the 15 s timer elapsed since the last accepted message
  let timer: ReturnType<typeof setTimeout> | undefined;

  const emit = () => listeners.forEach((l) => l());

  const setState = (state: DisplayState) => {
    // Same Display_State keeps the clock (1.8, 5.2); a different one restarts it.
    if (state === snapshot.state && snapshot.stateStartedAt !== 0) return;
    snapshot = { state, stateStartedAt: now() };
    emit();
  };

  const armTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      silent = true;
      setState("offline");
    }, OFFLINE_AFTER_MS);
  };

  const onMessage = (event: { data: unknown }) => {
    const message = parseStateMessage(event.data);
    if (message === undefined) return; // 6.3
    // Newest sentAt wins (5.8). After silence there is no live state to compare with (5.7).
    if (!silent && appliedSentAt !== undefined && message.sentAt <= appliedSentAt) return;
    appliedSentAt = message.sentAt;
    silent = false;
    armTimer();
    setState(message.state);
  };

  // Closing the window tells the Control_Room, so it can ask the user to keep the light open.
  // A reload also sends it; the hello on load clears the reminder again.
  const onPageHide = () => channel?.postMessage({ kind: "bye" });

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      channel ??= new BroadcastChannel(CHANNEL_NAME) as unknown as ChannelLike;
      channel.addEventListener("message", onMessage);
      channel.postMessage({ kind: "hello" });
      if (typeof window !== "undefined") window.addEventListener("pagehide", onPageHide);
    },
    stop() {
      if (typeof window !== "undefined") window.removeEventListener("pagehide", onPageHide);
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (channel !== undefined) {
        channel.removeEventListener("message", onMessage);
        channel.close();
        channel = options.channel;
      }
    },
  };
}
