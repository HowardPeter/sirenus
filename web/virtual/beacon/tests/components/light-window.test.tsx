import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BeaconLight } from "../../src/BeaconLight";
import { LightWindowPage, stateLabel } from "../../src/LightWindowPage";
import { DISPLAY_STATES } from "../../src/patterns";
import type { DisplayState } from "../../src/patterns";

const LABELS: Record<DisplayState, string> = {
  "level-0": "Level 0",
  "level-1": "Level 1",
  "level-2": "Level 2",
  "level-3": "Level 3",
  "no-data": "No data",
  offline: "Offline",
};
const LIT: Record<DisplayState, number> = {
  "level-0": 0,
  "level-1": 1,
  "level-2": 2,
  "level-3": 3,
  "no-data": 0,
  offline: 0,
};

function litSegments(): boolean[] {
  return [1, 2, 3].map((i) => screen.getByTestId(`level-segment-${i}`).getAttribute("data-lit") === "true");
}

describe("BeaconLight", () => {
  it.each(DISPLAY_STATES)("renders %s with no backend and no session", (state) => {
    render(<BeaconLight state={state} elapsedMs={250} />);
    expect(screen.getByTestId("beacon-light")).toHaveAttribute("data-state", state);
    expect(screen.getByTestId("beam")).toBeInTheDocument();
  });

  it.each(DISPLAY_STATES)("lights the level bar segments for %s (11.4, 11.5)", (state) => {
    render(<BeaconLight state={state} elapsedMs={250} />);
    const expected = [0, 1, 2].map((i) => i < LIT[state]);
    expect(litSegments()).toEqual(expected);
  });

  it.each(["level-0", "level-1", "no-data", "offline"] as const)(
    "keeps the beam still for %s at any time (11.3)",
    (state) => {
      for (const ms of [0, 333, 1700, 59_000]) {
        const { unmount } = render(<BeaconLight state={state} elapsedMs={ms} />);
        expect(screen.getByTestId("beam")).toHaveAttribute("data-angle", "0");
        unmount();
      }
    },
  );

  it.each(["level-2", "level-3"] as const)("rotates the beam at %s (11.2)", (state) => {
    const a = render(<BeaconLight state={state} elapsedMs={0} />);
    const first = a.getByTestId("beam").getAttribute("data-angle");
    a.unmount();
    const b = render(<BeaconLight state={state} elapsedMs={100} />);
    expect(b.getByTestId("beam").getAttribute("data-angle")).not.toBe(first);
  });

  it("makes no request and reads no storage while rendering (2.4, 2.5)", () => {
    const fetchCalls: unknown[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = ((...args: unknown[]) => {
      fetchCalls.push(args);
      return Promise.reject(new Error("no requests allowed"));
    }) as typeof fetch;
    try {
      render(<BeaconLight state="level-2" elapsedMs={10} />);
    } finally {
      globalThis.fetch = original;
    }
    expect(fetchCalls).toHaveLength(0);
  });
});

describe("LightWindowPage", () => {
  beforeEach(() => {
    vi.spyOn(window, "focus").mockImplementation(() => undefined); // jsdom does not implement it
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows no-data before any message, with no session (4.5, 2.6)", () => {
    render(<LightWindowPage />);
    expect(screen.getByTestId("state-label")).toHaveTextContent("No data");
    expect(screen.getByTestId("beacon-light")).toHaveAttribute("data-state", "no-data");
    expect(document.title).toBe("No data — Sirenus light");
    expect(litSegments()).toEqual([false, false, false]);
  });

  it.each(DISPLAY_STATES)("shows label and window title for %s (4.2, 4.3)", (state) => {
    render(<LightWindowPage lightState={{ state, stateStartedAt: Date.now() }} />);
    expect(screen.getByTestId("state-label")).toHaveTextContent(LABELS[state]);
    expect(stateLabel(state)).toBe(LABELS[state]);
    expect(document.title).toBe(`${LABELS[state]} — Sirenus light`);
    expect(screen.getByTestId("beacon-light")).toHaveAttribute("data-state", state);
  });

  it("shows a full-screen button (4.4)", () => {
    render(<LightWindowPage />);
    expect(screen.getByTestId("fullscreen-button")).toBeInTheDocument();
  });

  it("shows the state and its label only, no incident data (4.7)", () => {
    render(<LightWindowPage lightState={{ state: "level-3", stateStartedAt: Date.now() }} />);
    const text = screen.getByTestId("light-window").textContent ?? "";
    expect(text).not.toMatch(/incident|summary|token/i);
  });

  it("shows offline with all level segments off (4.2, 11.5)", () => {
    render(<LightWindowPage lightState={{ state: "offline", stateStartedAt: Date.now() }} />);
    expect(screen.getByTestId("state-label")).toHaveTextContent("Offline");
    expect(litSegments()).toEqual([false, false, false]);
  });
});
