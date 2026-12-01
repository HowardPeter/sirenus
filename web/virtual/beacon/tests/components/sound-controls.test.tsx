import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AudioEngine } from "../../src/audio";
import { LightWindowPage, UNLOCK_RETRY_MS } from "../../src/LightWindowPage";

interface FakeEngine extends AudioEngine {
  calls: string[];
}

/** A fake engine: records calls, no Web Audio. */
function fakeEngine(initiallyLocked: boolean): FakeEngine {
  let locked = initiallyLocked;
  const listeners = new Set<(l: boolean) => void>();
  const calls: string[] = [];
  return {
    calls,
    setState: (s) => void calls.push(`setState:${s}`),
    mute: () => void calls.push("mute"),
    unmute: () => void calls.push("unmute"),
    unlock: async () => {
      calls.push("unlock");
      locked = false;
      for (const l of [...listeners]) l(false);
    },
    isLocked: () => locked,
    onLockedChange: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    dispose: () => listeners.clear(),
  };
}

const LEVEL_2 = { state: "level-2" as const, stateStartedAt: Date.now() };

describe("sound controls", () => {
  beforeEach(() => {
    vi.spyOn(window, "focus").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("has no unlock button; a click anywhere unlocks and hides the hint (owner change to 9.1, 9.2)", async () => {
    const engine = fakeEngine(true);
    render(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} />);
    expect(screen.queryByTestId("sound-unlock-button")).not.toBeInTheDocument();
    expect(screen.getByTestId("sound-locked-hint")).toHaveTextContent("Click anywhere to turn on sound");

    await act(async () => {
      fireEvent.pointerDown(screen.getByTestId("light-window"));
    });
    expect(engine.calls).toContain("unlock");
    expect(screen.queryByTestId("sound-locked-hint")).not.toBeInTheDocument();
  });

  it("retries the unlock on a timer while locked", async () => {
    vi.useFakeTimers();
    try {
      const engine = fakeEngine(true);
      render(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} />);
      expect(engine.calls).not.toContain("unlock");
      await act(async () => {
        vi.advanceTimersByTime(UNLOCK_RETRY_MS);
      });
      expect(engine.calls).toContain("unlock");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows no hint when audio is not locked", () => {
    render(<LightWindowPage lightState={LEVEL_2} audioEngine={fakeEngine(false)} />);
    expect(screen.queryByTestId("sound-locked-hint")).not.toBeInTheDocument();
  });

  it("draws the light at once while audio is locked (9.3)", () => {
    const engine = fakeEngine(true);
    render(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} />);
    expect(screen.getByTestId("sound-locked-hint")).toBeInTheDocument();
    expect(screen.getByTestId("beacon-light")).toHaveAttribute("data-state", "level-2");
    expect(screen.getByTestId("state-label")).toHaveTextContent("Level 2");
  });

  it("disposes the engine when the window hides, so the siren stops", () => {
    const engine = fakeEngine(false);
    const dispose = vi.spyOn(engine, "dispose");
    render(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} />);
    window.dispatchEvent(new Event("pagehide"));
    expect(dispose).toHaveBeenCalled();
  });

  it("keeps the level's sound time across a drop to offline and back", () => {
    const engine = fakeEngine(false);
    const seen: [string, number | undefined][] = [];
    engine.setState = (s, e) => void seen.push([s, e]);
    const t0 = Date.now();
    const { rerender } = render(<LightWindowPage lightState={{ state: "level-3", stateStartedAt: t0 }} audioEngine={engine} />);
    rerender(<LightWindowPage lightState={{ state: "offline", stateStartedAt: t0 + 1 }} audioEngine={engine} />);
    vi.spyOn(Date, "now").mockReturnValue(t0 + 20_000);
    rerender(<LightWindowPage lightState={{ state: "level-3", stateStartedAt: t0 + 20_000 }} audioEngine={engine} />);
    const last = seen[seen.length - 1]!;
    expect(last[0]).toBe("level-3");
    expect(last[1]).toBeGreaterThanOrEqual(19_000);
  });

  it("labels the button Mute, then Unmute, and calls the engine (9.4, 9.5)", () => {
    const engine = fakeEngine(false);
    render(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} />);
    const mute = screen.getByTestId("mute-button");
    expect(mute).toHaveTextContent(/^Mute$/);

    fireEvent.click(mute);
    expect(mute).toHaveTextContent(/^Unmute$/);
    expect(engine.calls).toContain("mute");

    fireEvent.click(mute);
    expect(mute).toHaveTextContent(/^Mute$/);
    expect(engine.calls).toContain("unmute");
  });

  it("starts with Mute off after a reload (9.6)", () => {
    const first = render(<LightWindowPage lightState={LEVEL_2} audioEngine={fakeEngine(false)} />);
    fireEvent.click(screen.getByTestId("mute-button"));
    expect(screen.getByTestId("mute-button")).toHaveTextContent(/^Unmute$/);
    first.unmount();

    const engine = fakeEngine(false);
    render(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} />);
    expect(screen.getByTestId("mute-button")).toHaveTextContent(/^Mute$/);
    expect(engine.calls).not.toContain("mute");
  });

  it("goes quiet during a phone call and back after it, without touching the user's Mute (owner request)", () => {
    const engine = fakeEngine(false);
    const { rerender } = render(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} phoneCall={false} />);
    expect(engine.calls).not.toContain("mute");
    rerender(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} phoneCall={true} />);
    expect(engine.calls.filter((c) => c === "mute")).toHaveLength(1);
    expect(screen.getByTestId("phone-call-hint")).toBeInTheDocument();
    expect(screen.getByTestId("mute-button")).toHaveTextContent(/^Mute$/);
    rerender(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} phoneCall={false} />);
    expect(engine.calls.filter((c) => c === "unmute")).toHaveLength(1);
    expect(screen.queryByTestId("phone-call-hint")).not.toBeInTheDocument();
  });

  it("stays muted after a call when the user had pressed Mute", () => {
    const engine = fakeEngine(false);
    const { rerender } = render(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} phoneCall={false} />);
    fireEvent.click(screen.getByTestId("mute-button"));
    rerender(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} phoneCall={true} />);
    rerender(<LightWindowPage lightState={LEVEL_2} audioEngine={engine} phoneCall={false} />);
    expect(engine.calls).toEqual(expect.arrayContaining(["mute"]));
    expect(engine.calls).not.toContain("unmute");
  });
});
