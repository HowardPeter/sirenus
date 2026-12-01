/**
 * Reminder when a virtual window closes (owner request, outside the virtual-light and virtual-phone
 * specs). The Light_Window and the Phone_Window post `{kind:"bye"}` on their channel when the page
 * hides; their `{kind:"hello"}` on load clears it again, so a reload or a reopen hides the reminder.
 * Only `kind` is read: nothing else crosses. This file must not import from `web/virtual/`.
 */
import { useEffect, useState } from "react";

export const LIGHT_CHANNEL = "sirenus-light";
export const PHONE_CHANNEL = "sirenus-phone";

/** The part of BroadcastChannel the hook uses; a fake in tests. */
export interface ClosedChannel {
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  removeEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  close(): void;
}

export type ClosedChannelFactory = (name: string) => ClosedChannel;

const defaultFactory: ClosedChannelFactory = (name) => new BroadcastChannel(name);

function kindOf(data: unknown): unknown {
  return typeof data === "object" && data !== null ? (data as { kind?: unknown }).kind : undefined;
}

export interface VirtualWindowClosedOptions {
  readonly light: boolean;
  readonly phone: boolean;
  readonly createChannel?: ClosedChannelFactory;
}

/** True after a watched window said bye and before any watched window said hello again. */
export function useVirtualWindowClosed(options: VirtualWindowClosedOptions): {
  readonly closed: boolean;
  dismiss(): void;
} {
  const { light, phone } = options;
  const createChannel = options.createChannel ?? defaultFactory;
  const [closedSet, setClosedSet] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined" && options.createChannel === undefined) return undefined;
    const names = [...(light ? [LIGHT_CHANNEL] : []), ...(phone ? [PHONE_CHANNEL] : [])];
    const cleanups = names.map((name) => {
      const channel = createChannel(name);
      const listener = (event: { data: unknown }) => {
        const kind = kindOf(event.data);
        if (kind !== "bye" && kind !== "hello") return;
        setClosedSet((prev) => {
          const next = new Set(prev);
          if (kind === "bye") next.add(name);
          else next.delete(name);
          return next;
        });
      };
      channel.addEventListener("message", listener);
      return () => {
        channel.removeEventListener("message", listener);
        channel.close();
      };
    });
    return () => cleanups.forEach((c) => c());
    // createChannel is a test seam; a new function each render must not reopen the channels.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [light, phone]);

  return { closed: closedSet.size > 0, dismiss: () => setClosedSet(new Set()) };
}
