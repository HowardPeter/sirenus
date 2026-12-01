/**
 * Phone-window port (virtual-phone 1.4, 1.5, 2.4): new window, reuse, `about:blank`, blocked, focus.
 * A fake opener stands in for `window.open`; no request is made to find the window.
 */
import { describe, expect, it, vi } from "vitest";
import {
  createPhoneWindowPort,
  PHONE_URL,
  PHONE_WINDOW_NAME,
  phoneWindowFeatures,
  type PhoneWindowHandle,
} from "../../src/virtual-phone/window-port";

const host = () => ({ screenX: 100, screenY: 50, outerWidth: 1400 });

function fakeHandle(href: string) {
  const handle = { location: { href }, focus: vi.fn() };
  return handle satisfies PhoneWindowHandle;
}

describe("PhoneWindowPort.open", () => {
  it("opens a new window by name with popup features and navigates the blank one (1.4)", () => {
    const handle = fakeHandle("about:blank");
    const opener = vi.fn((..._args: unknown[]) => handle);
    const result = createPhoneWindowPort(opener, host).open();
    expect(result).toEqual({ opened: true, blocked: false });
    expect(opener).toHaveBeenCalledTimes(1);
    expect(opener).toHaveBeenCalledWith("", PHONE_WINDOW_NAME, phoneWindowFeatures(host()));
    expect(PHONE_WINDOW_NAME).toBe("sirenus-phone");
    expect(handle.location.href).toBe(PHONE_URL);
    expect(handle.focus).toHaveBeenCalledTimes(1);
  });

  it("passes name and popup features on every call, also when the window exists (reuse)", () => {
    const handle = fakeHandle("about:blank");
    const opener = vi.fn((..._args: unknown[]) => handle);
    const port = createPhoneWindowPort(opener, host);
    port.open();
    port.open();
    expect(opener).toHaveBeenCalledTimes(2);
    for (const call of opener.mock.calls) {
      expect(call[1]).toBe(PHONE_WINDOW_NAME);
      expect(call[2]).toMatch(/^popup,/);
    }
  });

  it("only focuses a window that is not at about:blank, so a running call is not reloaded", () => {
    const handle = fakeHandle("https://app.example.test/virtual/phone/index.html");
    const result = createPhoneWindowPort(() => handle, host).open();
    expect(result).toEqual({ opened: true, blocked: false });
    expect(handle.location.href).toBe("https://app.example.test/virtual/phone/index.html");
    expect(handle.focus).toHaveBeenCalledTimes(1);
  });

  it("treats an unreadable address as not blank: focus only, still opened", () => {
    const handle: PhoneWindowHandle = {
      get location(): { href: string } {
        throw new Error("cross-origin");
      },
      focus: vi.fn(),
    };
    const result = createPhoneWindowPort(() => handle, host).open();
    expect(result).toEqual({ opened: true, blocked: false });
    expect(handle.focus).toHaveBeenCalledTimes(1);
  });

  it("reports blocked when the opener returns null (1.6, 2.7)", () => {
    expect(createPhoneWindowPort(() => null, host).open()).toEqual({ opened: false, blocked: true });
  });

  it("still reports opened when focus throws", () => {
    const handle = { location: { href: "about:blank" }, focus: () => { throw new Error("no focus"); } };
    expect(createPhoneWindowPort(() => handle, host).open()).toEqual({ opened: true, blocked: false });
  });

  it("makes no network request to find the window", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    try {
      createPhoneWindowPort(() => fakeHandle("about:blank"), host).open();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("phoneWindowFeatures (1.5)", () => {
  it("puts the right edge of the phone on the right edge of the host window", () => {
    expect(phoneWindowFeatures(host())).toBe("popup,width=380,height=680,left=1120,top=50");
  });

  it("never uses a negative position", () => {
    expect(phoneWindowFeatures({ screenX: -50, screenY: -10, outerWidth: 200 })).toContain("left=0,top=0");
  });
});
