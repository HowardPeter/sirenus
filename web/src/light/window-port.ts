/**
 * Light-window port over `window.open` (spec virtual-light, design "Window port"; 3.2, 3.3, 3.5,
 * 3.6, 3.8, 7.6). Every call passes the popup features, so a new window is a popup and not a tab.
 * Only a window still at `about:blank` is navigated to the Light_Url; any other window is only
 * focused, so a running Light_Window is never reloaded, even after a Control_Room reload.
 * The window opens at the top-left corner of the Control_Room window, so it never covers the
 * centred Start_Dialog (owner change to 3.6).
 * This file must not import from `web/virtual/` (10.2).
 */
import type { LightWindowPort } from "./ports";
import { LIGHT_URL } from "./virtual-flag";

export const LIGHT_WINDOW_NAME = "sirenus-light";
export const LIGHT_WINDOW_WIDTH = 480;
export const LIGHT_WINDOW_HEIGHT = 640;

/** The part of the Control_Room window used to place the light. */
export interface LightHostBounds {
  readonly screenX: number;
  readonly screenY: number;
}

/** Popup features with the light's top-left corner on the top-left corner of the host window. */
export function lightWindowFeatures(host: LightHostBounds): string {
  const left = Math.max(0, Math.round(host.screenX));
  const top = Math.max(0, Math.round(host.screenY));
  return `popup,width=${LIGHT_WINDOW_WIDTH},height=${LIGHT_WINDOW_HEIGHT},left=${left},top=${top}`;
}

/** The part of a Window the port uses; a fake in tests. */
export interface LightWindowHandle {
  readonly location: { href: string };
  focus(): void;
}

export type LightWindowOpener = (url: string, name: string, features: string) => LightWindowHandle | null;

const defaultOpener: LightWindowOpener = (url, name, features) => window.open(url, name, features);
const defaultHost = (): LightHostBounds => window;

function isBlank(handle: LightWindowHandle): boolean {
  try {
    return handle.location.href === "about:blank";
  } catch {
    // Unreadable address: not ours to navigate. Focus only.
    return false;
  }
}

export function createWindowPort(
  open: LightWindowOpener = defaultOpener,
  host: () => LightHostBounds = defaultHost,
): LightWindowPort {
  return {
    available: true,
    open() {
      const handle = open("", LIGHT_WINDOW_NAME, lightWindowFeatures(host()));
      if (handle === null) return { opened: false, blocked: true };
      try {
        if (isBlank(handle)) handle.location.href = LIGHT_URL;
        handle.focus();
      } catch {
        // The window exists but refused navigation or focus: it is open, not blocked.
      }
      return { opened: true, blocked: false };
    },
  };
}
