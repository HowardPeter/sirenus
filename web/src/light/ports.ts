/**
 * Three thin ports to spec `virtual-light` (design "Three thin ports", 13.2, 14.2, 17.6, 20.1 to 20.5).
 * The control room depends on these only. The wire format of the Light_Channel belongs to
 * `virtual-light`; the message types here are the minimum the sender needs (20.6).
 */
import { createContext, createElement, useContext, type ComponentType, type ReactNode } from "react";
import type { DisplayState } from "./display-state";

/** State_Message: the display state and `sentAt` only (20.6). */
export interface StateMessage {
  readonly state: DisplayState;
  /** Epoch ms at send time. The newest `sentAt` wins in the Light_Window. */
  readonly sentAt: number;
}

export type Unsubscribe = () => void;

/** Light_Channel: send a State_Message, receive a Hello_Message (20.1, 20.3). */
export interface LightChannelPort {
  send(message: StateMessage): void;
  /** Called when a Light_Window announces itself and wants the current state at once (20.3). */
  onHello(listener: () => void): Unsubscribe;
}

/** Light-window port: open the Light_Window and report a blocked popup (20.4, 20.5). */
export interface LightWindowPort {
  /** False for the stand-in ports. The shell hides its light button by the Light_Flag, not by this (virtual-light 10.4). */
  readonly available: boolean;
  /** `blocked` when the browser refused the popup, so the notice shows (20.5). */
  open(): { readonly opened: boolean; readonly blocked: boolean };
}

/** Inline light size in px (13.2, 14.2). */
export const LIGHT_SIZE_MIN = 24;
export const LIGHT_SIZE_MAX = 32;

export interface LightComponentProps {
  readonly state: DisplayState;
  /** 24 to 32 px. */
  readonly size: number;
}

/** Light component slot: screens render this, never the Virtual_Light component itself. */
export type LightComponent = ComponentType<LightComponentProps>;

export interface LightPorts {
  readonly channel: LightChannelPort;
  readonly window: LightWindowPort;
  readonly Light: LightComponent;
}

const LightPortsContext = createContext<LightPorts | undefined>(undefined);

/** Provides the three ports, the same way as the Data_Source. */
export function LightPortsProvider(props: { readonly ports: LightPorts; readonly children?: ReactNode }) {
  return createElement(LightPortsContext.Provider, { value: props.ports }, props.children);
}

function useLightPorts(): LightPorts {
  const ports = useContext(LightPortsContext);
  if (ports === undefined) throw new Error("light ports need a LightPortsProvider");
  return ports;
}

export function useLightChannel(): LightChannelPort {
  return useLightPorts().channel;
}

export function useLightWindow(): LightWindowPort {
  return useLightPorts().window;
}

/** Like `useLightWindow`, but undefined without a provider (Drill_Control renders in tests without one). */
export function useOptionalLightWindow(): LightWindowPort | undefined {
  return useContext(LightPortsContext)?.window;
}

/** The light component slot as a component; clamps size to 24 to 32 px. */
export function LightSlot(props: LightComponentProps) {
  const { Light } = useLightPorts();
  const size = Math.min(LIGHT_SIZE_MAX, Math.max(LIGHT_SIZE_MIN, props.size));
  return createElement(Light, { state: props.state, size });
}
