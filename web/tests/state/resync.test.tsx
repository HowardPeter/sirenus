import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RESYNC_MS, useResync } from "../../src/state/resync";

function Probe({ fn }: { fn: () => unknown }) {
  useResync(fn);
  return null;
}
function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  setVisibility("visible");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useResync", () => {
  it("calls every 30 s while visible", async () => {
    const fn = vi.fn();
    render(<Probe fn={fn} />);
    await advance(RESYNC_MS - 1);
    expect(fn).not.toHaveBeenCalled();
    await advance(1);
    expect(fn).toHaveBeenCalledTimes(1);
    await advance(RESYNC_MS);
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("calls at once on visibilitychange to visible and online, not on focus", async () => {
    const fn = vi.fn();
    render(<Probe fn={fn} />);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => void window.dispatchEvent(new Event("online")));
    await act(async () => void window.dispatchEvent(new Event("focus")));
    expect(fn).toHaveBeenCalledTimes(2);
  });

  it("runs all registered jobs one after the other, never in parallel", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const order: string[] = [];
    const job = (name: string) => async () => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      order.push(`${name}:start`);
      await new Promise((r) => setTimeout(r, 100));
      order.push(`${name}:end`);
      inFlight -= 1;
    };
    render(
      <>
        <Probe fn={job("a")} />
        <Probe fn={job("b")} />
        <Probe fn={job("c")} />
      </>,
    );
    await advance(RESYNC_MS + 1000);
    expect(maxInFlight).toBe(1);
    expect(order).toEqual(["a:start", "a:end", "b:start", "b:end", "c:start", "c:end"]);
  });

  it("drops a trigger that arrives while a round is running", async () => {
    let calls = 0;
    const slow = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 5000));
    };
    render(<Probe fn={slow} />);
    await act(async () => void window.dispatchEvent(new Event("online")));
    await act(async () => void window.dispatchEvent(new Event("online")));
    await advance(5000);
    expect(calls).toBe(1);
  });

  it("never calls while the tab is hidden", async () => {
    const fn = vi.fn();
    render(<Probe fn={fn} />);
    setVisibility("hidden");
    await advance(RESYNC_MS * 4);
    await act(async () => void document.dispatchEvent(new Event("visibilitychange")));
    await act(async () => void window.dispatchEvent(new Event("online")));
    expect(fn).not.toHaveBeenCalled();
  });

  it("uses the latest callback and cleans up on unmount", async () => {
    const a = vi.fn();
    const b = vi.fn();
    const { rerender, unmount } = render(<Probe fn={a} />);
    rerender(<Probe fn={b} />);
    await advance(RESYNC_MS);
    expect(a).not.toHaveBeenCalled();
    expect(b).toHaveBeenCalledTimes(1);
    unmount();
    await advance(RESYNC_MS * 2);
    await act(async () => void window.dispatchEvent(new Event("online")));
    expect(b).toHaveBeenCalledTimes(1);
  });
});
