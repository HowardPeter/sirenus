/**
 * Component tests for the Result_Chip, Result_Popover, notice, Step_List and chip labels
 * (control-room-drill 3.9, 14.2, 14.5, 15.1, 15.2, 15.3, 15.5, 16.1, 16.6, 16.7, 16.10, 19.3, 19.6).
 * Selected by `data-testid`. Fake timers; DrillSource and Data_Source are injected, so no network is involved.
 */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DrillControl } from "../../src/app/DrillControl";
import { DrillNotice } from "../../src/app/DrillNotice";
import { DrillStateProvider } from "../../src/app/drill-state";
import { LiveStateProvider } from "../../src/app/live-state";
import { Providers } from "../../src/app/Providers";
import type { DataSource, IncidentSummary, TimelineEvent } from "../../src/data/data-source";
import type { DrillRun, DrillScenario, DrillSource } from "../../src/data/drill-source";
import type { DrillConfigState } from "../../src/data/live/drill-config";
import { drillText } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";

const ON: DrillConfigState = { status: "on", drillApiUrl: "https://drill.example.test", callMode: "stub" };
const session = { getAccessToken: async () => "t", renew: async () => true };
const NOW = "2026-11-01T10:03:00Z";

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
const done = (endReason: NonNullable<DrillRun["endReason"]>, failure?: DrillRun["failure"]): DrillRun => ({
  ...injecting,
  phase: "done",
  endReason,
  ...(failure === undefined ? {} : { failure }),
  phaseStartedAt: { ...injecting.phaseStartedAt, done: "2026-11-01T10:02:00Z" },
});

const SUMMARY: IncidentSummary = {
  incidentId: "i1",
  status: "open",
  summary: "alarm",
  occurredAt: "2026-11-01T10:01:30Z",
};
const OPENED = { type: "opened", incidentId: "i1", seq: 1, at: "2026-11-01T10:01:30Z", sourceOccurredAt: "2026-11-01T10:01:30Z" };
const ACKED = { type: "acked", incidentId: "i1", seq: 2, at: "2026-11-01T10:02:10Z", tier: 1, name: "Ann", role: "primary", channel: "phone" };

function makeData(incidents: readonly IncidentSummary[], timeline: readonly object[]): DataSource {
  return {
    listIncidents: vi.fn(async (q: { status: "open" | "closed" }) => ({
      ok: true as const,
      value: { incidents: q.status === "closed" ? [] : incidents, serverTime: 0 },
    })),
    getIncident: vi.fn(async () => ({ ok: true as const, value: { incident: SUMMARY, timeline, serverTime: 0 } })),
    subscribeEvents: (_l: (e: TimelineEvent) => void) => () => {},
    getConnectionStatus: () => "connected" as const,
    subscribeConnection: () => () => {},
  } as unknown as DataSource;
}

interface Harness {
  readonly listRuns: ReturnType<typeof vi.fn>;
}

function mount(run: DrillRun, opts: { incidents?: readonly IncidentSummary[]; timeline?: readonly object[] } = {}): Harness {
  const listRuns = vi.fn(async () => ({ ok: true as const, value: [run] }));
  const source: DrillSource = {
    listScenarios: async () => ({ ok: true as const, value: [scenario] }),
    listRuns,
    start: vi.fn(),
    end: vi.fn(),
  };
  render(
    <MantineProvider>
      <Providers dataSource={makeData(opts.incidents ?? [], opts.timeline ?? [])} lightPorts={createFakeLightPorts()}>
        <LiveStateProvider>
          <DrillStateProvider session={session as never} loadConfig={async () => ON} createSource={() => source}>
            <DrillControl />
          </DrillStateProvider>
        </LiveStateProvider>
      </Providers>
    </MantineProvider>,
  );
  return { listRuns };
}

const flush = () => act(async () => vi.advanceTimersByTimeAsync(0));
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));
const clickTid = (id: string) => fireEvent.click(screen.getByTestId(id));
const text = (id: string) => screen.getByTestId(id).textContent;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(NOW));
  window.sessionStorage.clear();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Result_Chip (15.1, 15.2, 19.1, 19.2)", () => {
  it("shows the title and reason for a finished Run under 10 minutes old", async () => {
    mount(done("ended"));
    await flush();
    expect(text("drill-control-label")).toBe("Drill · The slow morning · Fault ended");
    expect(screen.queryByTestId("drill-control-start")).toBeNull();
  });

  it("turns into Start drill at 10 minutes without a status read (15.1)", async () => {
    const h = mount(done("ended"));
    await flush();
    expect(screen.getByTestId("drill-control-result")).toBeTruthy();
    // From now on a read never answers, so only the chip's own clock can change the control.
    h.listRuns.mockImplementation(() => new Promise(() => {}));
    await advance(7 * 60 * 1000); // 10:10:00; done at 10:02:00, so 8 minutes old
    expect(screen.getByTestId("drill-control-result")).toBeTruthy();
    await advance(60 * 1000); // 9 minutes
    expect(screen.getByTestId("drill-control-result")).toBeTruthy();
    await advance(60 * 1000 + 1000); // just over 10 minutes
    expect(screen.queryByTestId("drill-control-result")).toBeNull();
    expect(text("drill-control-start")).toBe(drillText.startButton);
  });

  it("names the reason in its own element, 'Failed' for `failed` (19.2)", async () => {
    mount(done("failed"));
    await flush();
    expect(text("drill-result-reason")).toBe("Failed");
    cleanup();
    mount(done("max_duration"));
    await flush();
    expect(text("drill-result-reason")).toBe("Max time");
  });
});

describe("Result_Popover (15.3, 15.5, 19.3, 19.6)", () => {
  it("shows the title link, the Ended row, the text and the Review link for `ended` (15.3, 19.3)", async () => {
    mount(done("ended"));
    await flush();
    clickTid("drill-control-result");
    expect(text("result-title")).toContain("The slow morning");
    expect(screen.getByText(/Example Co 2020/).closest("a")?.getAttribute("href")).toBe(scenario.postmortem.url);
    expect(text("phase-row-ended")).toContain("Ended · Fault ended");
    expect(text("result-text")).toBe(drillText.resultTexts.ended);
    expect(screen.getByTestId("result-review-link")).toBeTruthy();
    expect(screen.queryByTestId("result-alert")).toBeNull();
  });

  it("shows the red denied text for `fault_start_denied` (19.6)", async () => {
    mount(done("failed", "fault_start_denied"));
    await flush();
    clickTid("drill-control-result");
    expect(text("result-text")).toBe(drillText.resultTexts.failedDenied);
    expect(screen.getByTestId("result-alert").getAttribute("data-color")).toBe("red");
  });

  it("✕ dismisses it for the tab session and shows Start drill (15.2, 15.3)", async () => {
    mount(done("ended"));
    await flush();
    clickTid("drill-control-result");
    clickTid("result-dismiss");
    expect(screen.queryByTestId("result-popover")).toBeNull();
    expect(text("drill-control-start")).toBe(drillText.startButton);
    expect(Object.values(window.sessionStorage).join("|")).toContain("run-1");
    cleanup();
    mount(done("ended")); // a new page load in the same tab session
    await flush();
    expect(screen.queryByTestId("drill-control-result")).toBeNull();
  });

  it("Start drill in the popover opens the dialog and closes the popover (15.5)", async () => {
    mount(done("ended"));
    await flush();
    clickTid("drill-control-result");
    clickTid("result-start-drill");
    await flush();
    expect(screen.queryByTestId("result-popover")).toBeNull();
    expect(screen.getByTestId("drill-start-submit")).toBeTruthy();
  });
});

describe("Drill_Notice (14.2, 14.5)", () => {
  it("shows the title and body with a close button that calls onClose", () => {
    const onClose = vi.fn();
    render(
      <MantineProvider>
        <DrillNotice visible onClose={onClose} />
      </MantineProvider>,
    );
    const card = text("drill-notice-card");
    expect(card).toContain(drillText.faultOnNotice.title);
    expect(card).toContain(drillText.faultOnNotice.body);
    fireEvent.click(screen.getByTestId("drill-notice-close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders nothing when not visible", () => {
    render(
      <MantineProvider>
        <DrillNotice visible={false} onClose={() => {}} />
      </MantineProvider>,
    );
    expect(screen.queryByTestId("drill-notice")).toBeNull();
  });
});

describe("Step_List and chip labels (3.9, 16.1, 16.6, 16.7, 16.10)", () => {
  async function openRunning() {
    await flush();
    clickTid("drill-control-running");
    await flush();
  }
  const states = () => ["1", "2", "3"].map((n) => screen.getByTestId(`step-${n}`).getAttribute("data-state"));

  it("step 1: 'Waiting for alarm' with time in phase, step 1 current, default variant (3.9, 16.6)", async () => {
    mount(injecting);
    await openRunning();
    expect(text("drill-control-label")).toMatch(/^Drill · The slow morning · Waiting for alarm \d/);
    expect(screen.getByTestId("drill-control-running").getAttribute("data-filled")).toBe("false");
    expect(states()).toEqual(["current", "later", "later"]);
    expect(text("step-1")).toContain(drillText.steps.alarmWaiting);
  });

  it("step 2: 'Acknowledge' with no time, step 1 done (16.1, 16.6)", async () => {
    mount(injecting, { incidents: [SUMMARY], timeline: [OPENED] });
    await openRunning();
    expect(text("drill-control-label")).toBe("Drill · The slow morning · Acknowledge");
    expect(states()).toEqual(["done", "current", "later"]);
    expect(text("step-1")).toContain(drillText.steps.alarmDone);
    expect(text("step-2")).toContain(drillText.steps.ackWaiting);
  });

  it("step 3: 'Next: press End fault' in the filled variant, step 3 never done (16.1, 16.6, 16.7)", async () => {
    mount(injecting, { incidents: [SUMMARY], timeline: [OPENED, ACKED] });
    await openRunning();
    expect(text("drill-control-label")).toBe("Drill · The slow morning · Next: press End fault");
    expect(screen.getByTestId("drill-control-running").getAttribute("data-filled")).toBe("true");
    expect(states()).toEqual(["done", "done", "current"]);
    expect(text("step-2")).toContain("Acknowledged (phone)");
    expect(text("step-3")).toContain(drillText.steps.fix);
  });

  it("with `endRequested`: 'Ending fault', no time, default variant, no Step_List (16.10)", async () => {
    mount({ ...injecting, endRequested: "2026-11-01T10:02:30Z" } as DrillRun, {
      incidents: [SUMMARY],
      timeline: [OPENED, ACKED], // step 3 would be filled without endRequested
    });
    await openRunning();
    expect(text("drill-control-label")).toBe("Drill · The slow morning · Ending fault");
    expect(screen.getByTestId("drill-control-running").getAttribute("data-filled")).toBe("false");
    expect(screen.queryByTestId("step-list")).toBeNull();
    expect(text("ending-line")).toBe(drillText.endingFault);
    await advance(5000);
    expect(text("drill-control-label")).toBe("Drill · The slow morning · Ending fault");
  });
});
