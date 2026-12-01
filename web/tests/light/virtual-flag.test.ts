import { afterEach, describe, expect, it, vi } from "vitest";
import { isVirtualLightEnabled, LIGHT_URL } from "../../src/light/virtual-flag";

// Requirements 10.3, 10.4, 10.8: the Light_Flag is one compile-time read; no fetch, no manifest.

describe("virtual-flag", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is on when the build flag is true (vitest default)", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    expect(isVirtualLightEnabled()).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("is off when the build flag is false", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("__SIRENUS_VIRTUAL_LIGHT__", false);
    expect(isVirtualLightEnabled()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("is off when the flag is not defined at all", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("__SIRENUS_VIRTUAL_LIGHT__", undefined);
    expect(isVirtualLightEnabled()).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("exposes the fixed Light_Url", () => {
    expect(LIGHT_URL).toBe("/virtual/beacon/index.html");
  });
});
