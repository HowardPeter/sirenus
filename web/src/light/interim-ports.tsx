/**
 * Interim light ports (spec control-room-ui-fix, design "Interim ports").
 * Never-throwing stand-ins for spec `virtual-light`. The production wiring names them in
 * one place (`interimLightPorts`), so `virtual-light` replaces them there.
 */
import { InlineLight } from "./inline-light";
import type { LightPorts } from "./ports";

export const interimLightPorts: LightPorts = {
  channel: {
    send: () => {},
    onHello: () => () => {},
  },
  window: {
    available: false,
    open: () => ({ opened: false, blocked: false }),
  },
  Light: InlineLight,
};
