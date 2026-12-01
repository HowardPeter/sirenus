/** Window port (spec virtual-light task 6.5). **Validates: Requirements 3.2, 3.3, 3.5, 3.8, 7.6** */
import { describe, expect, it, vi } from "vitest";
import {
  LIGHT_WINDOW_NAME,
  createWindowPort,
  lightWindowFeatures,
  type LightWindowHandle,
} from "../../src/light/window-port";
import { LIGHT_URL } from "../../src/light/virtual-flag";

function fakeWindow(href: string) {
  const handle = { location: { href }, focus: vi.fn() } satisfies LightWindowHandle;
  return handle;
}

describe("createWindowPort", () => {
  it("navigates a new blank window to the Light_Url and focuses it (3.2, 3.3)", () => {
    const win = fakeWindow("about:blank");
    const open = vi.fn(() => win);
    expect(createWindowPort(open).open()).toEqual({ opened: true, blocked: false });
    expect(open).toHaveBeenCalledWith("", LIGHT_WINDOW_NAME, expect.stringMatching(/^popup,/));
    expect(win.location.href).toBe(LIGHT_URL);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it("focuses but does not navigate an existing window at another address (Control_Room reload, 3.5, 7.6)", () => {
    const win = fakeWindow("http://localhost/virtual/beacon/index.html");
    const port = createWindowPort(() => win);
    expect(port.open()).toEqual({ opened: true, blocked: false });
    expect(win.location.href).toBe("http://localhost/virtual/beacon/index.html");
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it("reuses the window on later calls without reloading it (3.5)", () => {
    const win = fakeWindow("about:blank");
    const port = createWindowPort(() => win);
    port.open();
    // After the first call the real window has left about:blank and now shows the page.
    win.location.href = "http://localhost" + LIGHT_URL;
    const shown = win.location.href;
    port.open();
    expect(win.location.href).toBe(shown);
    expect(win.focus).toHaveBeenCalledTimes(2);
  });

  it("reports blocked when window.open returns null, without throwing (3.8)", () => {
    expect(createWindowPort(() => null).open()).toEqual({ opened: false, blocked: true });
  });

  it("passes the name and popup features on every call (3.2)", () => {
    const open = vi.fn(() => fakeWindow("about:blank"));
    const port = createWindowPort(open, () => ({ screenX: 100, screenY: 40 }));
    port.open();
    port.open();
    port.open();
    expect(open).toHaveBeenCalledTimes(3);
    for (const call of open.mock.calls) {
      expect(call).toEqual(["", LIGHT_WINDOW_NAME, "popup,width=480,height=640,left=100,top=40"]);
    }
  });

  it("puts the light at the top-left corner of the Control_Room window, never off-screen", () => {
    expect(lightWindowFeatures({ screenX: 1920.4, screenY: 0 })).toBe("popup,width=480,height=640,left=1920,top=0");
    expect(lightWindowFeatures({ screenX: -8, screenY: -8 })).toBe("popup,width=480,height=640,left=0,top=0");
  });
});
