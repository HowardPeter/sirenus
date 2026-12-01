/** Owner-requested notices: siren window and the closed-window reminder. */
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSirenActive } from "../../src/light/siren-window";
import {
  LIGHT_CHANNEL,
  PHONE_CHANNEL,
  useVirtualWindowClosed,
  type ClosedChannel,
} from "../../src/app/virtual-window-closed";
import type { Level } from "../../src/light/display-state";

afterEach(() => vi.useRealTimers());

describe("useSirenActive", () => {
  it("is on for 60 s after level 3 and 30 s after level 2, off for levels 0 and 1", () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ level }: { level: Level }) => useSirenActive(level), {
      initialProps: { level: 1 as Level },
    });
    expect(result.current).toBe(false);
    rerender({ level: 3 });
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(59_999));
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toBe(false);
    rerender({ level: 2 });
    expect(result.current).toBe(true);
    act(() => vi.advanceTimersByTime(30_000));
    expect(result.current).toBe(false);
    rerender({ level: 0 });
    expect(result.current).toBe(false);
  });
});

function fakeChannels() {
  const listeners = new Map<string, (e: { data: unknown }) => void>();
  const closed: string[] = [];
  const create = (name: string): ClosedChannel => ({
    addEventListener: (_t, l) => listeners.set(name, l),
    removeEventListener: () => listeners.delete(name),
    close: () => closed.push(name),
  });
  const post = (name: string, data: unknown) => act(() => listeners.get(name)?.({ data }));
  return { create, post, listeners, closed };
}

describe("useVirtualWindowClosed", () => {
  it("turns on at a bye and off at the hello of a reopened window", () => {
    const f = fakeChannels();
    const { result } = renderHook(() => useVirtualWindowClosed({ light: true, phone: true, createChannel: f.create }));
    expect(result.current.closed).toBe(false);
    f.post(LIGHT_CHANNEL, { kind: "bye" });
    expect(result.current.closed).toBe(true);
    f.post(PHONE_CHANNEL, { kind: "bye" });
    f.post(LIGHT_CHANNEL, { kind: "hello" });
    expect(result.current.closed).toBe(true); // the phone is still closed
    f.post(PHONE_CHANNEL, { kind: "hello" });
    expect(result.current.closed).toBe(false);
  });

  it("ignores other messages and can be dismissed", () => {
    const f = fakeChannels();
    const { result } = renderHook(() => useVirtualWindowClosed({ light: true, phone: false, createChannel: f.create }));
    expect([...f.listeners.keys()]).toEqual([LIGHT_CHANNEL]);
    f.post(LIGHT_CHANNEL, { kind: "light-state", state: "no-data", sentAt: 1 });
    f.post(LIGHT_CHANNEL, null);
    expect(result.current.closed).toBe(false);
    f.post(LIGHT_CHANNEL, { kind: "bye" });
    act(() => result.current.dismiss());
    expect(result.current.closed).toBe(false);
  });

  it("closes its channels on unmount", () => {
    const f = fakeChannels();
    const { unmount } = renderHook(() => useVirtualWindowClosed({ light: true, phone: true, createChannel: f.create }));
    unmount();
    expect(f.closed.sort()).toEqual([LIGHT_CHANNEL, PHONE_CHANNEL]);
  });
});
