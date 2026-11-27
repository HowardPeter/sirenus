/** Fakes of the three light ports (design "Three thin ports"). Static, no motion, no timers. */
import { createElement } from "react";
import type {
  LightChannelPort,
  LightComponent,
  LightPorts,
  LightWindowPort,
  StateMessage,
} from "../../src/light/ports";

export interface FakeLightChannel extends LightChannelPort {
  /** Every State_Message sent, in order. */
  readonly sent: StateMessage[];
  /** Simulates a Hello_Message from a Light_Window. */
  emitHello(): void;
}

export function createFakeLightChannel(): FakeLightChannel {
  const sent: StateMessage[] = [];
  const listeners = new Set<() => void>();
  return {
    sent,
    send: (message) => {
      sent.push(message);
    },
    onHello: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    emitHello: () => {
      for (const l of [...listeners]) l();
    },
  };
}

export interface FakeLightWindow extends LightWindowPort {
  openCount: number;
  /** When true, `open` reports a blocked popup. */
  blocked: boolean;
  /** Settable so tests can drive both button states (1.5, 1.6). */
  available: boolean;
}

export function createFakeLightWindow(options: { blocked?: boolean; available?: boolean } = {}): FakeLightWindow {
  const fake: FakeLightWindow = {
    available: options.available ?? true,
    openCount: 0,
    blocked: options.blocked ?? false,
    open() {
      fake.openCount += 1;
      return { opened: !fake.blocked, blocked: fake.blocked };
    },
  };
  return fake;
}

const COLOURS: Record<string, string> = {
  "0": "#2e9e5b",
  "1": "#e0b030",
  "2": "#d03030",
  "3": "#8a1010",
  "no-data": "#808080",
  offline: "#404040",
};

/** Static coloured dot. `data-testid="light-slot"` and `data-display-state` expose the received state. */
export const FakeLightComponent: LightComponent = ({ state, size }) =>
  createElement("span", {
    "data-testid": "light-slot",
    "data-display-state": String(state),
    "data-size": String(size),
    style: {
      display: "inline-block",
      width: size,
      height: size,
      borderRadius: "50%",
      backgroundColor: COLOURS[String(state)],
    },
  });

export interface FakeLightPorts extends LightPorts {
  readonly channel: FakeLightChannel;
  readonly window: FakeLightWindow;
}

export function createFakeLightPorts(options: { blocked?: boolean; available?: boolean } = {}): FakeLightPorts {
  return {
    channel: createFakeLightChannel(),
    window: createFakeLightWindow(options),
    Light: FakeLightComponent,
  };
}

/** Display_State read back from a rendered fake slot element. */
export function readDisplayState(el: Element): string | null {
  return el.getAttribute("data-display-state");
}
