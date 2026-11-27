// Light sender (20.1, 20.2, 20.3, 20.6 to 20.9). Depends only on LightChannelPort and builds no
// channel of its own. The 5 s tick comes from a Web Worker created through an injectable factory;
// there is no main-thread timer here.
import type { DisplayState } from "./display-state";
import type { LightChannelPort } from "./ports";
import { HEARTBEAT_TICK, type HeartbeatCommand } from "./heartbeat-protocol";

export const HEARTBEAT_INTERVAL_MS = 5000;

/** The part of a Worker the sender uses; a fake in tests. */
export interface HeartbeatWorker {
  postMessage(command: HeartbeatCommand): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  terminate(): void;
}

export type HeartbeatWorkerFactory = () => HeartbeatWorker;

/** Real factory; bundled by Vite. Not called in tests. */
export const createHeartbeatWorker: HeartbeatWorkerFactory = () =>
  new Worker(new URL("./heartbeat.worker.ts", import.meta.url), { type: "module" }) as unknown as HeartbeatWorker;

export interface LightSenderOptions {
  readonly channel: LightChannelPort;
  readonly createWorker?: HeartbeatWorkerFactory;
  readonly now?: () => number;
  readonly intervalMs?: number;
}

export interface LightSender {
  /** Set the current Display_State; sends when it changed (20.1). */
  setState(state: DisplayState): void;
  /** A Timeline_Event was received (20.7). Call after the state is updated. */
  notifyTimelineEvent(): void;
  /** The Socket went up or down (20.8). Call after the state is updated. */
  notifySocketChange(): void;
  /** Start the heartbeat and the Hello listener (20.2, 20.3). */
  start(): void;
  stop(): void;
}

export function createLightSender(options: LightSenderOptions): LightSender {
  const { channel } = options;
  const createWorker = options.createWorker ?? createHeartbeatWorker;
  const now = options.now ?? Date.now;
  const intervalMs = options.intervalMs ?? HEARTBEAT_INTERVAL_MS;

  let state: DisplayState = "no-data";
  let worker: HeartbeatWorker | undefined;
  let unsubscribeHello: (() => void) | undefined;

  const send = (): void => channel.send({ state, sentAt: now() });

  return {
    setState(next) {
      if (next === state) return;
      state = next;
      send();
    },
    notifyTimelineEvent: send,
    notifySocketChange: send,
    start() {
      if (worker !== undefined) return;
      unsubscribeHello = channel.onHello(send);
      worker = createWorker();
      worker.addEventListener("message", (event) => {
        if (event.data === HEARTBEAT_TICK) send();
      });
      worker.postMessage({ type: "start", intervalMs });
    },
    stop() {
      unsubscribeHello?.();
      unsubscribeHello = undefined;
      if (worker !== undefined) {
        worker.postMessage({ type: "stop" });
        worker.terminate();
        worker = undefined;
      }
    },
  };
}
