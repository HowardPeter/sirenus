/**
 * Phone_Relay runtime (virtual-phone design "Phone_Relay", 7.2, 7.6, 7.7, 7.9, 8.1, 8.2, 12.1, 12.2).
 * One Control_Room tab holds the Web Lock `sirenus-phone-relay` and answers on the BroadcastChannel
 * `sirenus-phone`. Events come from the existing timeline intake (`subscribeEvents`); the relay opens
 * no Socket. Imports nothing from `web/virtual/`; the seam is the pinned message shapes.
 */
import type { DataSource, Tier, TimelineEvent } from "../data/data-source";
import { HEARTBEAT_TICK, type HeartbeatCommand } from "../light/heartbeat-protocol";
import { sendPhoneAck, type PhoneAckResult } from "./ack";
import { requestCallAudio, type AudioOutcome } from "./audio";
import { createForwardFilter, deriveCurrentCall, type CallEventFields } from "./call-event";

export const PHONE_CHANNEL_NAME = "sirenus-phone";
export const PHONE_LOCK_NAME = "sirenus-phone-relay";
/** Under the 5 s promise of 7.7, with margin for a throttled background tab. */
export const RELAY_HEARTBEAT_INTERVAL_MS = 4000;

export interface RelayChannel {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
}

export interface RelayWorker {
  postMessage(command: HeartbeatCommand): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  terminate(): void;
}

/** The part of `navigator.locks` the relay uses; a fake in tests. */
export interface RelayLockManager {
  request(
    name: string,
    options: { signal: AbortSignal },
    callback: () => Promise<void>,
  ): Promise<unknown>;
}

export interface PhoneRelayOptions {
  readonly source: Pick<DataSource, "subscribeEvents" | "ack">;
  /** Timelines the Control_Room already holds for open Incidents (12.1). */
  readonly getOpenTimelines: () => Iterable<readonly TimelineEvent[]>;
  readonly audioUrl: string;
  readonly getAccessToken: () => string | null;
  readonly fetchFn?: typeof fetch;
  readonly createChannel?: (name: string) => RelayChannel;
  readonly createWorker?: () => RelayWorker;
  readonly locks?: RelayLockManager;
  readonly intervalMs?: number;
}

export interface PhoneRelay {
  /** Ask for the lock; the relay runs only once granted (8.1). */
  start(): void;
  /** Release the lock and stop everything (8.2). */
  stop(): void;
}

const defaultChannel = (name: string): RelayChannel => new BroadcastChannel(name);
const defaultWorker = (): RelayWorker =>
  new Worker(new URL("./heartbeat.worker.ts", import.meta.url), { type: "module" }) as unknown as RelayWorker;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isTier = (v: unknown): v is Tier => v === 1 || v === 2;
const onlyKeys = (o: Obj, keys: readonly string[]): boolean => Object.keys(o).every((k) => keys.includes(k));

type Request =
  | { readonly kind: "hello" }
  | { readonly kind: "audio-request"; readonly requestId: string; readonly incidentId: string; readonly tier: Tier }
  | { readonly kind: "ack-request"; readonly requestId: string; readonly incidentId: string };

/** Parses a message the phone sends; anything else is ignored with no reply (8.7). */
export function parseRequest(data: unknown): Request | undefined {
  if (!isObj(data)) return undefined;
  switch (data.kind) {
    case "hello":
      return onlyKeys(data, ["kind"]) ? { kind: "hello" } : undefined;
    case "audio-request":
      if (!onlyKeys(data, ["kind", "requestId", "incidentId", "tier"])) return undefined;
      if (!isStr(data.requestId) || !isStr(data.incidentId) || !isTier(data.tier)) return undefined;
      return { kind: "audio-request", requestId: data.requestId, incidentId: data.incidentId, tier: data.tier };
    case "ack-request":
      if (!onlyKeys(data, ["kind", "requestId", "incidentId"])) return undefined;
      if (!isStr(data.requestId) || !isStr(data.incidentId)) return undefined;
      return { kind: "ack-request", requestId: data.requestId, incidentId: data.incidentId };
    default:
      return undefined;
  }
}

export function createPhoneRelay(options: PhoneRelayOptions): PhoneRelay {
  const createChannel = options.createChannel ?? defaultChannel;
  const createWorker = options.createWorker ?? defaultWorker;
  const intervalMs = options.intervalMs ?? RELAY_HEARTBEAT_INTERVAL_MS;

  let abort: AbortController | undefined;
  let release: (() => void) | undefined;

  function run(): () => void {
    const channel = createChannel(PHONE_CHANNEL_NAME);
    const forward = createForwardFilter();
    // Audio and ack replies arrive after async work; once torn down the channel is closed and
    // postMessage would throw, so late replies are dropped (the phone asks again via hello).
    let closed = false;
    const send = (message: unknown): void => {
      if (!closed) channel.postMessage(message);
    };

    const unsubscribe = options.source.subscribeEvents((event) => {
      const message = forward(event);
      if (message !== undefined) send(message);
    });

    const onMessage = (event: { data: unknown }): void => {
      const request = parseRequest(event.data);
      if (request === undefined) return;
      if (request.kind === "hello") {
        const call: CallEventFields | undefined = deriveCurrentCall(options.getOpenTimelines());
        send(call === undefined ? { kind: "hello-reply" } : { kind: "hello-reply", call });
      } else if (request.kind === "audio-request") {
        void requestCallAudio(
          {
            audioUrl: options.audioUrl,
            getAccessToken: options.getAccessToken,
            ...(options.fetchFn ? { fetchFn: options.fetchFn } : {}),
          },
          request.incidentId,
          request.tier,
        ).then((out: AudioOutcome) =>
          send(
            out.ok
              ? { kind: "audio-reply", requestId: request.requestId, ok: true, bytes: out.bytes, mime: out.mime }
              : { kind: "audio-reply", requestId: request.requestId, ok: false },
          ),
        );
      } else {
        void sendPhoneAck(options.source, request.incidentId).then((result: PhoneAckResult) =>
          send({ kind: "ack-result", requestId: request.requestId, result }),
        );
      }
    };
    channel.addEventListener("message", onMessage);

    const worker = createWorker();
    worker.addEventListener("message", (event) => {
      if (event.data === HEARTBEAT_TICK) send({ kind: "heartbeat" });
    });
    worker.postMessage({ type: "start", intervalMs });
    send({ kind: "heartbeat" }); // the phone learns of a new holder at once (8.2)

    return () => {
      closed = true;
      unsubscribe();
      channel.removeEventListener("message", onMessage);
      channel.close();
      worker.postMessage({ type: "stop" });
      worker.terminate();
    };
  }

  return {
    start() {
      if (abort !== undefined) return;
      const controller = new AbortController();
      abort = controller;
      const locks = options.locks ?? (navigator.locks as unknown as RelayLockManager);
      void locks
        .request(PHONE_LOCK_NAME, { signal: controller.signal }, () => {
          const teardown = run();
          return new Promise<void>((resolve) => {
            release = () => {
              teardown();
              resolve();
            };
          });
        })
        .catch(() => undefined); // an abort before the grant rejects; nothing to undo
    },
    stop() {
      abort?.abort();
      abort = undefined;
      release?.();
      release = undefined;
    },
  };
}
