/**
 * Inline light: a static dot in the beacon colours (spec virtual-light, design "Inline dot";
 * 2.7, 9.7, 11.6). No blink, no rotation, no sound, no AudioContext. Colours and size come
 * from `levels.css` (classes `cr-inline-light`, one data-size rule per px from 24 to 32).
 */
import type { LightComponent } from "./ports";

export const InlineLight: LightComponent = ({ state, size }) => (
  <span
    className="cr-inline-light"
    data-testid="light-slot"
    data-display-state={String(state)}
    data-size={String(Math.min(32, Math.max(24, Math.round(size))))}
    aria-hidden="true"
  />
);
