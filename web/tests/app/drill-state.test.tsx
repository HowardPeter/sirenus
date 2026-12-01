/**
 * Component tests for the drill provider (control-room-drill 1.5, 1.6, 2.2 to 2.5, 2.7).
 * Fake timers; the DrillSource and config loader are injected, so no network is involved.
 */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DrillStateProvider, useDrillState } from "../../src/app/drill-state";
import { DataSourceProvider, type DataSource, type TimelineEvent } from "../../src/data/data-source";
import type { DrillRun, DrillSource } from "../../src/data/drill-source";
import type { DrillConfigState } from "../../src/data/live/drill-config";

const ON: DrillConfigState = { status: "on", drillApiUrl: "https://drill.example.test", callMode: "real" };

const activeRun: DrillRun = {
  runId: "run-1",
  scenarioId: "s1",
  phase: "injecting",
  phaseStartedAt: { warming: "2026-11-01T10:00:00Z", injecting: "2026-11-01T10:01:00Z" },
  latestFaultEnd: "2026-11-01T10:10:00Z",
  pageAlarmArn: "arn:test", settling: false,
};
const doneRun: DrillRun = { ...activeRun, phase: "done" };

function fakeDataSource() {
  let listener: ((e: TimelineEvent) => void) | undefined;
  const source = {
    subscribeEvents: (l: (e: TimelineEvent) => void) => {
      listener = l;
      return () => {
        listener = undefined;
      };
    },
  } as unknown as DataSource;
  const push = (type: "opened" | "closed" | "acked") =>
    act(() => {
      listener?.({ type, incidentId: "i1", seq: 1, at: "2026-11-01T10:00:00Z", sourceOccurredAt: "x" } as unknown as TimelineEvent);
    });
  return { source, push };
}

function fakeDrillSource(runs: () => readonly DrillRun[]) {
  const listRuns = vi.fn(async () => ({ ok: true as const, value: runs() }));
  const source: DrillSource = {
    listScenarios: vi.fn(async () => ({ ok: true as const, value: [] })),
    listRuns,
    start: vi.fn(),
    end: vi.fn(),
  };
  return { source, listRuns };
}

function Probe() {
  const s = useDrillState();
  return (
    <div>
      <span data-testid="on">{String(s.on)}</span>
      <span data-testid="phase">{s.run?.phase ?? "none"}</span>
    </div>
  );
}

const session = { getAccessToken: async () => "t", renew: async () => true };

function mount(opts: { config: DrillConfigState; source: DrillSource; data?: DataSource }) {
  const loadConfig = vi.fn(async () => opts.config);
  const createSource = vi.fn(() => opts.source);
  const data = opts.data ?? fakeDataSource().source;
  render(
    <DataSourceProvider source={data}>
      <DrillStateProvider session={session as never} loadConfig={loadConfig} createSource={createSource}>
        <Probe />
      </DrillStateProvider>
    </DataSourceProvider>,
  );
  return { loadConfig, createSource };
}

const flush = () => act(async () => vi.advanceTimersByTimeAsync(0));
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  setVisibility("visible");
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DrillStateProvider", () => {
  it("Drill_Off makes no source and no request, and arms no timer (1.5, 1.6)", async () => {
    const { source, listRuns } = fakeDrillSource(() => []);
    const { createSource } = mount({ config: { status: "off" }, source });
    await flush();
    await advance(60_000);
    expect(screen.getByTestId("on").textContent).toBe("false");
    expect(createSource).not.toHaveBeenCalled();
    expect(listRuns).not.toHaveBeenCalled();
  });

  it("makes no request while discovery is pending (1.4, 1.6)", async () => {
    const { source, listRuns } = fakeDrillSource(() => []);
    const createSource = vi.fn(() => source);
    render(
      <DataSourceProvider source={fakeDataSource().source}>
        <DrillStateProvider
          session={session as never}
          loadConfig={() => new Promise<DrillConfigState>(() => {})}
          createSource={createSource}
        >
          <Probe />
        </DrillStateProvider>
      </DataSourceProvider>,
    );
    await advance(60_000);
    expect(screen.getByTestId("on").textContent).toBe("false");
    expect(listRuns).not.toHaveBeenCalled();
    expect(createSource).not.toHaveBeenCalled();
  });

  it("reads once when the drill turns on, then every 30 s without an Active_Run (2.1, 2.3)", async () => {
    const { source, listRuns } = fakeDrillSource(() => []);
    mount({ config: ON, source });
    await flush();
    expect(screen.getByTestId("on").textContent).toBe("true");
    expect(listRuns).toHaveBeenCalledTimes(1);
    await advance(29_999);
    expect(listRuns).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(listRuns).toHaveBeenCalledTimes(2);
    await advance(30_000);
    expect(listRuns).toHaveBeenCalledTimes(3);
  });

  it("reads every 5 s while a Run is active (2.2)", async () => {
    const { source, listRuns } = fakeDrillSource(() => [activeRun]);
    mount({ config: ON, source });
    await flush();
    expect(screen.getByTestId("phase").textContent).toBe("injecting");
    expect(listRuns).toHaveBeenCalledTimes(1);
    await advance(4_999);
    expect(listRuns).toHaveBeenCalledTimes(1);
    await advance(1);
    expect(listRuns).toHaveBeenCalledTimes(2);
    await advance(5_000);
    expect(listRuns).toHaveBeenCalledTimes(3);
  });

  it("falls back to 30 s once the Run is done (2.2, 2.3)", async () => {
    let current: readonly DrillRun[] = [activeRun];
    const { source, listRuns } = fakeDrillSource(() => current);
    mount({ config: ON, source });
    await flush();
    current = [doneRun];
    await advance(5_000);
    expect(screen.getByTestId("phase").textContent).toBe("done");
    expect(listRuns).toHaveBeenCalledTimes(2);
    await advance(29_999);
    expect(listRuns).toHaveBeenCalledTimes(2);
    await advance(1);
    expect(listRuns).toHaveBeenCalledTimes(3);
  });

  it("keeps reading every 5 s while a done Run is settling, then falls back to 30 s (brief m8-drill-fix-2, 3.3)", async () => {
    let current: readonly DrillRun[] = [{ ...doneRun, settling: true }];
    const { source, listRuns } = fakeDrillSource(() => current);
    mount({ config: ON, source });
    await flush();
    expect(listRuns).toHaveBeenCalledTimes(1);
    await advance(5_000);
    expect(listRuns).toHaveBeenCalledTimes(2);
    await advance(5_000);
    expect(listRuns).toHaveBeenCalledTimes(3);
    current = [doneRun];
    await advance(5_000);
    expect(listRuns).toHaveBeenCalledTimes(4);
    await advance(29_999);
    expect(listRuns).toHaveBeenCalledTimes(4);
    await advance(1);
    expect(listRuns).toHaveBeenCalledTimes(5);
  });

  it("makes no read while the tab is hidden, and reads at once when it is visible again (2.4, 2.5)", async () => {
    const { source, listRuns } = fakeDrillSource(() => [activeRun]);
    mount({ config: ON, source });
    await flush();
    expect(listRuns).toHaveBeenCalledTimes(1);
    setVisibility("hidden");
    await advance(120_000);
    expect(listRuns).toHaveBeenCalledTimes(1);
    setVisibility("visible");
    await flush();
    expect(listRuns).toHaveBeenCalledTimes(2);
    await advance(5_000);
    expect(listRuns).toHaveBeenCalledTimes(3);
  });

  it("a pushed `opened` triggers a read, `closed` too, other events do not (2.7)", async () => {
    const { source, listRuns } = fakeDrillSource(() => []);
    const data = fakeDataSource();
    mount({ config: ON, source, data: data.source });
    await flush();
    expect(listRuns).toHaveBeenCalledTimes(1);
    data.push("opened");
    await flush();
    expect(listRuns).toHaveBeenCalledTimes(2);
    data.push("closed");
    await flush();
    expect(listRuns).toHaveBeenCalledTimes(3);
    data.push("acked");
    await flush();
    expect(listRuns).toHaveBeenCalledTimes(3);
  });

  it("a pushed `opened` while the tab is hidden makes no read (2.4, 2.7)", async () => {
    const { source, listRuns } = fakeDrillSource(() => []);
    const data = fakeDataSource();
    mount({ config: ON, source, data: data.source });
    await flush();
    setVisibility("hidden");
    data.push("opened");
    await flush();
    expect(listRuns).toHaveBeenCalledTimes(1);
  });
});
