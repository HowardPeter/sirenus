/** A silent socket must not freeze the shell: the server's state shows within 30 s (brief m8-drill-fix-2, 3.2). */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveStateProvider, useLiveState } from "../../src/app/live-state";
import { Providers } from "../../src/app/Providers";
import type { DataSource, IncidentSummary, TimelineEvent } from "../../src/data/data-source";
import { RESYNC_MS } from "../../src/state/resync";
import { createFakeLightPorts } from "../support/fake-light-ports";

const OPEN: IncidentSummary = {
  incidentId: "i1",
  status: "open",
  summary: "alarm",
  occurredAt: "2026-11-01T10:01:30Z",
  level: 3,
  lightLevel: 3,
} as IncidentSummary;
const OPENED = { type: "opened", incidentId: "i1", seq: 1, at: "2026-11-01T10:01:30Z", sourceOccurredAt: "2026-11-01T10:01:30Z" };

function makeData(state: { open: IncidentSummary[]; closed: IncidentSummary[] }) {
  const listIncidents = vi.fn(async (q: { status: "open" | "closed" }) => ({
    ok: true as const,
    value: { incidents: q.status === "open" ? state.open : state.closed, serverTime: 0 },
  }));
  const source = {
    listIncidents,
    getIncident: vi.fn(async (id: string) => ({
      ok: true as const,
      value: { incident: [...state.open, ...state.closed].find((i) => i.incidentId === id) ?? OPEN, timeline: [OPENED], serverTime: 0 },
    })),
    subscribeEvents: (_l: (e: TimelineEvent) => void) => () => {},
    // "connected" and silent: no push ever arrives.
    getConnectionStatus: () => "connected" as const,
    subscribeConnection: () => () => {},
  } as unknown as DataSource;
  return { source, listIncidents };
}

function Probe() {
  const s = useLiveState();
  return (
    <div>
      <span data-testid="level">{s.level}</span>
      <span data-testid="open">{Object.values(s.store.incidents).filter((i) => i.status === "open").length}</span>
    </div>
  );
}
function mount(source: DataSource) {
  render(
    <MantineProvider>
      <Providers dataSource={source} lightPorts={createFakeLightPorts()}>
        <LiveStateProvider>
          <Probe />
        </LiveStateProvider>
      </Providers>
    </MantineProvider>,
  );
}
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("LiveStateProvider resync", () => {
  it("an incident opened on the server shows Level 3 within 30 s without a push", async () => {
    const state = { open: [] as IncidentSummary[], closed: [] as IncidentSummary[] };
    const { source } = makeData(state);
    mount(source);
    await advance(0);
    expect(screen.getByTestId("level").textContent).toBe("0");
    state.open = [OPEN];
    await advance(RESYNC_MS);
    expect(screen.getByTestId("level").textContent).toBe("3");
    expect(screen.getByTestId("open").textContent).toBe("1");
  });

  it("an incident closed on the server leaves the open set within 30 s", async () => {
    const state = { open: [OPEN], closed: [] as IncidentSummary[] };
    const { source } = makeData(state);
    mount(source);
    await advance(0);
    expect(screen.getByTestId("open").textContent).toBe("1");
    state.closed = [{ ...OPEN, status: "closed" }];
    state.open = [];
    await advance(RESYNC_MS);
    expect(screen.getByTestId("open").textContent).toBe("0");
    expect(screen.getByTestId("level").textContent).toBe("0");
  });

  it("reads nothing while the tab is hidden", async () => {
    const { source, listIncidents } = makeData({ open: [], closed: [] });
    mount(source);
    await advance(0);
    const before = listIncidents.mock.calls.length;
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    await advance(RESYNC_MS * 4);
    expect(listIncidents.mock.calls.length).toBe(before);
  });

  it("a resync round sends one request at a time (the account allows 10 concurrent Lambdas)", async () => {
    const opens = ["i1", "i2", "i3"].map((id) => ({ ...OPEN, incidentId: id }));
    const state = { open: opens, closed: [] as IncidentSummary[] };
    const { source } = makeData(state);
    let inFlight = 0;
    let maxInFlight = 0;
    const slow = <T,>(fn: (...a: never[]) => Promise<T>) =>
      vi.fn(async (...a: never[]) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 50));
        try {
          return await fn(...a);
        } finally {
          inFlight -= 1;
        }
      });
    const s = source as unknown as Record<string, (...a: never[]) => Promise<unknown>>;
    mount(source);
    await advance(1000); // first load (parallel by design) settles
    s.listIncidents = slow(s.listIncidents!);
    s.getIncident = slow(s.getIncident!);
    maxInFlight = 0;
    await advance(RESYNC_MS + 2000);
    expect((s.getIncident as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(3);
    expect(maxInFlight).toBe(1);
  });
});
