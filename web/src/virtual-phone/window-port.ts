/**
 * Phone-window port over `window.open` (spec virtual-phone, design "Phone_Relay", Opening;
 * 1.2, 1.4, 1.5, 2.4, 2.5). Every call passes the name and the popup features, so a new window is a
 * popup and not a tab, and a Control_Room reload still finds the running window by name.
 * Only a window still at `about:blank` is navigated to the Phone_Url; any other window is only
 * focused, so a running call is never reloaded. The `left` feature puts the right edge of the phone
 * against the right edge of the Control_Room window (1.5).
 * This file must not import from `web/virtual/`.
 */

export const PHONE_WINDOW_NAME = "sirenus-phone";
export const PHONE_URL = "/virtual/phone/index.html";
export const PHONE_WINDOW_WIDTH = 380;
export const PHONE_WINDOW_HEIGHT = 680;

export interface PhoneOpenResult {
  readonly opened: boolean;
  readonly blocked: boolean;
}

/** Phone-window port: open the Phone_Window and report a blocked popup (1.6, 2.7). */
export interface PhoneWindowPort {
  open(): PhoneOpenResult;
}

/** The part of a Window the port uses; a fake in tests. */
export interface PhoneWindowHandle {
  readonly location: { href: string };
  focus(): void;
}

export type PhoneWindowOpener = (url: string, name: string, features: string) => PhoneWindowHandle | null;

/** The part of the Control_Room window used to place the phone. */
export interface HostBounds {
  readonly screenX: number;
  readonly screenY: number;
  readonly outerWidth: number;
}

const defaultOpener: PhoneWindowOpener = (url, name, features) => window.open(url, name, features);
const defaultHost = (): HostBounds => window;

/** Popup features with the phone's right edge on the right edge of the host window. */
export function phoneWindowFeatures(host: HostBounds): string {
  const left = Math.max(0, Math.round(host.screenX + host.outerWidth - PHONE_WINDOW_WIDTH));
  const top = Math.max(0, Math.round(host.screenY));
  return `popup,width=${PHONE_WINDOW_WIDTH},height=${PHONE_WINDOW_HEIGHT},left=${left},top=${top}`;
}

function isBlank(handle: PhoneWindowHandle): boolean {
  try {
    return handle.location.href === "about:blank";
  } catch {
    // Unreadable address: not ours to navigate. Focus only.
    return false;
  }
}

export function createPhoneWindowPort(
  open: PhoneWindowOpener = defaultOpener,
  host: () => HostBounds = defaultHost,
): PhoneWindowPort {
  return {
    open() {
      const handle = open("", PHONE_WINDOW_NAME, phoneWindowFeatures(host()));
      if (handle === null) return { opened: false, blocked: true };
      try {
        if (isBlank(handle)) handle.location.href = PHONE_URL;
        handle.focus();
      } catch {
        // The window exists but refused navigation or focus: it is open, not blocked.
      }
      return { opened: true, blocked: false };
    },
  };
}
