import { afterEach, describe, expect, it, vi } from "vitest";
import { createProductionLightPorts } from "../../src/app/production-deps";
import { interimLightPorts } from "../../src/light/interim-ports";
import { InlineLight } from "../../src/light/inline-light";

// Requirements 10.4, 10.5, 10.7: the flag picks real ports or the stand-ins.
afterEach(() => vi.unstubAllGlobals());

describe("createProductionLightPorts", () => {
  it("uses the stand-ins when the flag is off", () => {
    vi.stubGlobal("__SIRENUS_VIRTUAL_LIGHT__", false);
    const ports = createProductionLightPorts();
    expect(ports).toBe(interimLightPorts);
    expect(ports.window.available).toBe(false);
    expect(ports.window.open()).toEqual({ opened: false, blocked: false });
  });

  it("uses the real channel and window ports when the flag is on", () => {
    const instances: { name: string }[] = [];
    class FakeChannel {
      constructor(public name: string) {
        instances.push(this);
      }
      postMessage() {}
      addEventListener() {}
      removeEventListener() {}
      close() {}
    }
    vi.stubGlobal("__SIRENUS_VIRTUAL_LIGHT__", true);
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    const ports = createProductionLightPorts();
    expect(instances.map((i) => i.name)).toEqual(["sirenus-light"]);
    expect(ports.window.available).toBe(true);
    expect(ports.Light).toBe(InlineLight);
  });
});
