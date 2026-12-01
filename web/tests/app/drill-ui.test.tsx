/**
 * Component tests for Drill_Control, Start_Dialog and Running_Popover (control-room-drill
 * 3.2, 3.7, 4.6, 5.2, 5.8, 7.5, 7.6, 10.5, 10.6, 10.8, 13.3, 13.5). Selected by `data-testid`.
 * The provider gets an injected config loader and DrillSource, so no network is involved.
 */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DrillControl } from "../../src/app/DrillControl";
import { DrillStateProvider } from "../../src/app/drill-state";
import { DataSourceProvider, type DataSource, type TimelineEvent } from "../../src/data/data-source";
import type {
  DrillErrorKind,
  DrillResult,
  DrillRun,
  DrillScenario,
  DrillSource,
} from "../../src/data/drill-source";
import type { DrillConfigState } from "../../src/data/live/drill-config";
import { drillText } from "../../src/text/ui-text";

const ON: DrillConfigState = { status: "on", drillApiUrl: "https://drill.example.test", callMode: "stub" };
const session = { getAccessToken: async () => "t", renew: async () => true };

const scenario: DrillScenario = {
  id: "s1",
  order: 1,
  title: "The slow morning",
  postmortem: { company: "Example Co", date: "2020-01-01", url: "https://example.test/postmortem" },
  breaks: "Checkout slows down",
  story: "A short story.",
  maxDurationSeconds: 900,
};

const injecting: DrillRun = {
  runId: "run-1",
  scenarioId: "s1",
  phase: "injecting",
  phaseStartedAt: { warming: "2026-11-01T10:00:00Z", injecting: "2026-11-01T10:01:00Z" },
  latestFaultEnd: "2026-11-01T10:10:00Z",
  pageAlarmArn: "arn:test", settling: false,
};
const done: DrillRun = { ...injecting, phase: "done", endReason: "ended" };

const fail = (kind: DrillErrorKind) => ({ ok: false as const, error: { kind } });

function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

interface Harness {
  runs: { current: readonly DrillRun[] | "fail" };
  source: { listRuns: ReturnType<typeof vi.fn>; start: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn> };
  push(type: "opened" | "closed"): void;
}

function mount(
  opts: { runs?: readonly DrillRun[]; isDemoUser?: boolean; startOk?: DrillRun; introAudio?: DrillSource["introAudio"] } = {},
): Harness {
  const runs: Harness["runs"] = { current: opts.runs ?? [] };
  let listener: ((e: TimelineEvent) => void) | undefined;
  const data = {
    subscribeEvents: (l: (e: TimelineEvent) => void) => {
      listener = l;
      return () => {
        listener = undefined;
      };
    },
  } as unknown as DataSource;
  const listRuns = vi.fn(async () =>
    runs.current === "fail" ? fail("server") : { ok: true as const, value: runs.current },
  );
  const start = vi.fn(async (_id: string): Promise<DrillResult<DrillRun>> =>
    opts.startOk ? { ok: true as const, value: opts.startOk } : fail("server"),
  );
  const end = vi.fn(async (_id: string): Promise<DrillResult<DrillRun>> => fail("server"));
  const source: DrillSource = {
    listScenarios: async () => ({ ok: true as const, value: [scenario] }),
    listRuns,
    start,
    end,
    ...(opts.introAudio ? { introAudio: opts.introAudio } : {}),
  };
  render(
    <MantineProvider>
      <DataSourceProvider source={data}>
        <DrillStateProvider session={session as never} loadConfig={async () => ON} createSource={() => source}>
          <DrillControl isDemoUser={opts.isDemoUser ?? false} />
        </DrillStateProvider>
      </DataSourceProvider>
    </MantineProvider>,
  );
  return {
    runs,
    source: { listRuns, start, end },
    push: (type) =>
      act(() => {
        listener?.({ type, incidentId: "i1", seq: 1, at: "2026-11-01T10:00:00Z" } as unknown as TimelineEvent);
      }),
  };
}

const clickTid = (id: string) => fireEvent.click(screen.getByTestId(id));
const text = (id: string) => screen.getByTestId(id).textContent;

async function openPopover() {
  await screen.findByTestId("drill-control-running");
  clickTid("drill-control-running");
  await screen.findByTestId("phase-rows");
}

/** Waits until discovery has built the source (first read made), as in the app; then opens the dialog. */
async function openDialog(h: Harness) {
  await waitFor(() => expect(h.source.listRuns).toHaveBeenCalled());
  clickTid("drill-control-start");
  await screen.findByTestId("drill-scenario-s1");
}

afterEach(cleanup);

describe("Drill_Control", () => {
  it("shows Start drill with no Run and opens the dialog on click (3.2)", async () => {
    const h = mount();
    expect(text("drill-control-start")).toBe(drillText.startButton);
    expect(screen.queryByTestId("drill-control-running")).toBeNull();
    await openDialog(h);
    expect(screen.getByTestId("drill-start-submit")).toBeTruthy();
  });

  it("offers no way to open the dialog while a Run is active (3.7)", async () => {
    mount({ runs: [injecting] });
    await screen.findByTestId("drill-control-running");
    expect(screen.queryByTestId("drill-control-start")).toBeNull();
    clickTid("drill-control-running");
    await screen.findByTestId("phase-rows");
    expect(screen.queryByTestId("drill-start-submit")).toBeNull();
  });
});

describe("Start_Dialog", () => {
  it("asks for the scenario intro after an accepted start, and not after a failed one (owner request)", async () => {
    const introAudio = vi.fn(async () => undefined);
    const ok = mount({ startOk: injecting, introAudio });
    await openDialog(ok);
    clickTid("drill-start-submit");
    await waitFor(() => expect(introAudio).toHaveBeenCalledWith("s1"));
    cleanup();

    const failing = vi.fn(async () => undefined);
    const h = mount({ introAudio: failing });
    await openDialog(h);
    clickTid("drill-start-submit");
    await waitFor(() => expect(h.source.start).toHaveBeenCalled());
    expect(failing).not.toHaveBeenCalled();
  });

  it("shows the shared-demo line only for a Demo_User (4.6)", async () => {
    const h = mount({ isDemoUser: true });
    await openDialog(h);
    expect(screen.getByTestId("drill-shared-demo")).toBeTruthy();
    cleanup();
    const h2 = mount({ isDemoUser: false });
    await openDialog(h2);
    expect(screen.queryByTestId("drill-shared-demo")).toBeNull();
  });

  it("while starting: button is 'Starting…' and disabled, content stays (5.2)", async () => {
    const h = mount();
    const d = deferred<DrillResult<DrillRun>>();
    h.source.start.mockReturnValueOnce(d.promise);
    await openDialog(h);
    clickTid("drill-start-submit");
    await waitFor(() => expect(text("drill-start-submit")).toBe(drillText.starting));
    expect((screen.getByTestId("drill-start-submit") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("drill-scenario-s1")).toBeTruthy();
    expect(screen.getByTestId("drill-call-notice")).toBeTruthy();
    expect(h.source.start).toHaveBeenCalledWith("s1");
    await act(async () => {
      d.resolve(fail("busy"));
    });
  });

  it("after a failure the button is enabled and a new attempt replaces the alert (5.8)", async () => {
    const h = mount();
    h.source.start.mockResolvedValueOnce(fail("busy")).mockResolvedValueOnce(fail("daily_limit"));
    await openDialog(h);
    clickTid("drill-start-submit");
    await waitFor(() => expect(text("drill-start-alert")).toBe(drillText.startRefusals.busy));
    expect((screen.getByTestId("drill-start-submit") as HTMLButtonElement).disabled).toBe(false);
    clickTid("drill-start-submit");
    await waitFor(() => expect(text("drill-start-alert")).toBe(drillText.startRefusals.daily_limit));
    expect(screen.getAllByTestId("drill-start-alert")).toHaveLength(1);
  });

  it("stays open when a read finds an Active_Run, and a start then fails with busy (13.5)", async () => {
    const h = mount();
    h.source.start.mockResolvedValue(fail("busy"));
    await openDialog(h);
    h.runs.current = [injecting];
    h.push("opened");
    await screen.findByTestId("drill-control-running");
    expect(screen.getByTestId("drill-start-submit")).toBeTruthy();
    clickTid("drill-start-submit");
    await waitFor(() => expect(text("drill-start-alert")).toBe(drillText.startRefusals.busy));
  });

  it("still allows Start drill while the status is stale (10.8)", async () => {
    const h = mount();
    await waitFor(() => expect(h.source.listRuns).toHaveBeenCalledTimes(1));
    h.runs.current = "fail";
    h.push("opened");
    await waitFor(() => expect(h.source.listRuns).toHaveBeenCalledTimes(2));
    await openDialog(h);
    expect((screen.getByTestId("drill-start-submit") as HTMLButtonElement).disabled).toBe(false);
  });
});

describe("Running_Popover", () => {
  it("while ending: button is 'Ending…' and disabled (7.5)", async () => {
    const h = mount({ runs: [injecting] });
    const d = deferred<DrillResult<DrillRun>>();
    h.source.end.mockReturnValueOnce(d.promise);
    await openPopover();
    expect(text("end-fault")).toBe(drillText.endFault);
    clickTid("end-fault");
    await waitFor(() => expect(text("end-fault")).toBe(drillText.ending));
    expect((screen.getByTestId("end-fault") as HTMLButtonElement).disabled).toBe(true);
    expect(h.source.end).toHaveBeenCalledWith("run-1");
    await act(async () => {
      d.resolve(fail("server"));
    });
  });

  it("a failed end shows the alert and enables the button (7.6)", async () => {
    const h = mount({ runs: [injecting] });
    h.source.end.mockResolvedValueOnce(fail("server"));
    await openPopover();
    clickTid("end-fault");
    await waitFor(() => expect(text("end-error")).toBe(drillText.endFailed));
    expect((screen.getByTestId("end-fault") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a failed read keeps the control, shows the stale line, and Retry reads once (10.5, 10.6)", async () => {
    const h = mount({ runs: [injecting] });
    await openPopover();
    expect(screen.queryByTestId("stale-line")).toBeNull();
    h.runs.current = "fail";
    h.push("opened");
    await screen.findByTestId("stale-line");
    expect(text("stale-line")).toContain(drillText.retry);
    expect(text("drill-control-label")?.startsWith("Drill · The slow morning · Waiting for alarm")).toBe(true);
    const calls = h.source.listRuns.mock.calls.length;
    h.runs.current = [injecting];
    clickTid("stale-retry");
    await waitFor(() => expect(h.source.listRuns.mock.calls.length).toBe(calls + 1));
    await waitFor(() => expect(screen.queryByTestId("stale-line")).toBeNull());
  });

  it("closes when the Run reaches done, and the control shows Start drill (13.3)", async () => {
    const h = mount({ runs: [injecting] });
    await openPopover();
    h.runs.current = [done];
    h.push("closed");
    await waitFor(() => expect(screen.queryByTestId("phase-rows")).toBeNull());
    expect(screen.queryByTestId("end-fault")).toBeNull();
    expect(text("drill-control-start")).toBe(drillText.startButton);
  });
});
