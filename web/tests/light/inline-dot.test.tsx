/**
 * Inline dot (virtual-light 2.7, 9.7): a static dot, no sound, no AudioContext, no animation
 * timers. Every Display_State is rendered with an AudioContext spy installed.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InlineLight } from "../../src/light/inline-light";
import { LightPortsProvider, LightSlot } from "../../src/light/ports";
import type { DisplayState } from "../../src/light/display-state";
import { createFakeLightPorts } from "../support/fake-light-ports";

const STATES: DisplayState[] = [0, 1, 2, 3, "no-data", "offline"];

let created: number;

beforeEach(() => {
  created = 0;
  class SpyAudioContext {
    constructor() {
      created += 1;
    }
  }
  vi.stubGlobal("AudioContext", SpyAudioContext);
  vi.stubGlobal("webkitAudioContext", SpyAudioContext);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("inline dot (2.7, 9.7)", () => {
  it.each(STATES)("state %s creates no AudioContext and renders a static dot", (state) => {
    const rafSpy = vi.spyOn(window, "requestAnimationFrame");
    const timerSpy = vi.spyOn(window, "setInterval");
    const ports = { ...createFakeLightPorts(), Light: InlineLight };
    render(
      <LightPortsProvider ports={ports}>
        <LightSlot state={state} size={28} />
      </LightPortsProvider>,
    );
    const dot = screen.getByTestId("light-slot");
    expect(dot.getAttribute("data-display-state")).toBe(String(state));
    expect(dot.querySelector("audio")).toBeNull();
    expect(created).toBe(0);
    expect(rafSpy).not.toHaveBeenCalled();
    expect(timerSpy).not.toHaveBeenCalled();
  });

  it("keeps the dot between 24 and 32 px", () => {
    const ports = { ...createFakeLightPorts(), Light: InlineLight };
    render(
      <LightPortsProvider ports={ports}>
        <LightSlot state={2} size={96} />
      </LightPortsProvider>,
    );
    expect(screen.getByTestId("light-slot").getAttribute("data-size")).toBe("32");
  });
});
