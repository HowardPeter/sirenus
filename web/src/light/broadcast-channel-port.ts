/**
 * Light_Channel over a `BroadcastChannel` (spec virtual-light, design "Channel port"; 5.1, 5.2, 5.4,
 * 6.1, 6.2, 6.5). The wire format is a State_Message {kind, state, level?, sentAt} out and a
 * Hello_Message {kind} in. Nothing else crosses: no incident data, no session, no token.
 * This file must not import from `web/virtual/` (10.2).
 */
import type { LightChannelPort, StateMessage, Unsubscribe } from "./ports";

export const LIGHT_CHANNEL_NAME = "sirenus-light";

/** The part of BroadcastChannel the port uses; a fake in tests. */
export interface LightBroadcastChannel {
  postMessage(message: unknown): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
}

export type LightBroadcastChannelFactory = (name: string) => LightBroadcastChannel;

const defaultFactory: LightBroadcastChannelFactory = (name) => new BroadcastChannel(name);

/** Wire shape of a State_Message: `level` is present only when `state` is "level". */
export type WireStateMessage =
  | { readonly kind: "light-state"; readonly state: "level"; readonly level: 0 | 1 | 2 | 3; readonly sentAt: number }
  | { readonly kind: "light-state"; readonly state: "no-data" | "offline"; readonly sentAt: number };

export function toWireMessage(message: StateMessage): WireStateMessage {
  const { state, sentAt } = message;
  if (state === "no-data" || state === "offline") return { kind: "light-state", state, sentAt };
  return { kind: "light-state", state: "level", level: state, sentAt };
}

/** True only for a Hello_Message: an object whose `kind` is "hello". */
export function isHello(data: unknown): boolean {
  return typeof data === "object" && data !== null && (data as { kind?: unknown }).kind === "hello";
}

export function createBroadcastChannelPort(
  createChannel: LightBroadcastChannelFactory = defaultFactory,
): LightChannelPort {
  const channel = createChannel(LIGHT_CHANNEL_NAME);
  return {
    send(message) {
      channel.postMessage(toWireMessage(message));
    },
    onHello(listener): Unsubscribe {
      const handler = (event: { data: unknown }): void => {
        if (isHello(event.data)) listener();
      };
      channel.addEventListener("message", handler);
      return () => channel.removeEventListener("message", handler);
    },
  };
}
