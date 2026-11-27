/**
 * Interim light ports (spec control-room-ui-fix, design "Interim ports").
 * Never-throwing stand-ins for spec `virtual-light`. The production wiring names them in
 * one place (`interimLightPorts`), so `virtual-light` replaces them there.
 */
import type { DisplayState } from "./display-state";
import type { LightComponent, LightPorts } from "./ports";

const COLORS: Record<string, string> = {
  "0": "#2e9e5b",
  "1": "#d9b21f",
  "2": "#d93a2f",
  "3": "#8b1a1a",
  "no-data": "#6b7280",
  offline: "#374151",
};

function colorOf(state: DisplayState): string {
  return COLORS[String(state)] ?? COLORS["no-data"]!;
}

/** Static dot: no motion, no sound. */
export const InterimLight: LightComponent = ({ state, size }) => (
  <span
    data-testid="light-slot"
    data-display-state={String(state)}
    aria-hidden="true"
    style={{
      display: "inline-block",
      width: `${size}px`,
      height: `${size}px`,
      borderRadius: "50%",
      backgroundColor: colorOf(state),
    }}
  />
);

export const interimLightPorts: LightPorts = {
  channel: {
    send: () => {},
    onHello: () => () => {},
  },
  window: {
    available: false,
    open: () => ({ opened: false, blocked: false }),
  },
  Light: InterimLight,
};
