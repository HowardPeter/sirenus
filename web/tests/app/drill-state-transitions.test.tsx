/**
 * Component tests for the drill provider's transitions, dismissal and step state
 * (control-room-drill 13.3, 14.3, 14.4, 15.2, 15.6, 16.8, 16.9).
 * Fake timers; the DrillSource, the Data_Source and the config loader are injected.
 */
import "../support/jsdom-stubs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DrillStateProvider, useDrillState, useDrillStep } from "../../src/app/drill-state";
import { LiveStateProvider } from "../../src/app/live-state";
import { Providers } from "../../src/app/Providers";
import type { DataSource, IncidentSummary, TimelineEvent } from "../../src/data/data-source";
import type { DrillRun, DrillSource } from "../../src/data/drill-source";
import type { DrillConfigState } from "../../src/data/live/drill-config";
import { createFakeLightPorts } from "../support/fake-light-ports";

const ON: DrillConfigState = { status: "on", drillApiUrl: "https://drill.example.test", callMode: "real" };
const session = { getAccessToken: async () => "t", renew: async () => true };

const base: DrillRun = {
  runId: "run-1",
  scenarioId: "s1",
  phase: "warming",
  phaseStartedAt: { warming: "2026-11-01T10:00:00Z" },
  latestFaultEnd: "2026-11-01T10:10:00Z",
  pageAlarmArn: "arn:test", settling: false,
};
const warming: DrillRun = base;
const injecting: DrillRun = {
  ...base,
  phase: "injecting",
  phaseStartedAt: { warming: "2026-11-01T10:00:00Z", injecting: "2026-11-01T10:01:00Z" },
};
const doneFailed: DrillRun = {
  ...injecting,
  phase: "done",
  endReason: "failed",
  phaseStartedAt: { ...injecting.phaseStartedAt, done: "2026-11-01T10:02:00Z" },
};
const doneEnded: DrillRun = { ...doneFailed, endReason: "ended" };

interface Deferred {
  readonly promise: Promise<void>;
  release(): void;
}
function deferred(open = false): Deferred {
  let release!: () => void;
  const promise = new Promise<void>((r) => (release = r));
  if (open) release();
  return { promise, release };
}

/** Drill source whose `listRuns` returns `current.runs` once `gate` is released. */
function makeDrill(initial: readonly DrillRun[], gate: Deferred = deferred(true)) {
  const current = { runs: initial };
  const source: DrillSource = {
    listScenarios: vi.fn(async () => ({ ok: true as const, value: [] })),
    listRuns: vi.fn(async () => {
      await gate.promise;
      return { ok: true as const, value: current.runs };
    }),
    start: vi.fn(),
    end: vi.fn(),
  };
  return { source, current };
}

const OPENED = { type: "opened", incidentId: "i1", seq: 1, at: "2026-11-01T10:00:30Z", sourceOccurredAt: "2026-11-01T10:00:30Z" };
const ACKED = { type: "acked", incidentId: "i1", seq: 2, at: "2026-11-01T10:02:10Z", tier: 1, name: "Ann", role: "primary", channel: "phone" };

const SUMMARY: IncidentSummary = {
  incidentId: "i1",
  status: "open",
  summary: "alarm",
  occurredAt: "2026-11-01T10:00:30Z",
};

/** Data_Source with one open incident `i1`; `timeline` is what the incident read returns. */
function makeData(options: { timeline: readonly object[]; openGate?: Deferred }) {
  const listeners = new Set<(e: TimelineEvent) => void>();
  const gate = options.openGate ?? deferred(true);
  const source = {
    listIncidents: vi.fn(async (q: { status: "open" | "closed" }) => {
      if (q.status === "closed") return { ok: true as const, value: { incidents: [], serverTime: 0 } };
      await gate.promise;
      return { ok: true as const, value: { incidents: [SUMMARY], serverTime: 0 } };
    }),
    getIncident: vi.fn(async () => ({
      ok: true as const,
      value: { incident: SUMMARY, timeline: options.timeline, serverTime: 0 },
    })),
    subscribeEvents: (l: (e: TimelineEvent) => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getConnectionStatus: () => "connected" as const,
    subscribeConnection: () => () => {},
  } as unknown as DataSource;
  const push = (event: object) =>
    act(() => {
      for (const l of [...listeners]) l(event as unknown as TimelineEvent);
    });
  return { source, push };
}

function Probe() {
  const s = useDrillState();
  return (
    <div>
      <span data-testid="notice">{String(s.noticeVisible)}</span>
      <span data-testid="result-req">{s.resultPopoverRequest}</span>
      <span data-testid="running-req">{s.runningPopoverRequest}</span>
      <span data-testid="dismissed">{[...s.dismissedRunIds].join(",")}</span>
      <button data-testid="refresh" onClick={() => s.refresh()} />
      <button data-testid="dismiss" onClick={() => s.dismissResult("run-1")} />
      <button data-testid="dialog-open" onClick={() => s.setDialogOpen(true)} />
    </div>
  );
}

function StepProbe() {
  const { step, incident } = useDrillStep();
  return (
    <span data-testid="step">
      {incident?.id ?? "none"}:{step.currentStep}
    </span>
  );
}

function mountPlain(source: DrillSource, data?: DataSource) {
  const dataSource = data ?? makeData({ timeline: [] }).source;
  return render(
    <Providers dataSource={dataSource} lightPorts={createFakeLightPorts()}>
      <DrillStateProvider session={session as never} loadConfig={async () => ON} createSource={() => source}>
        <Probe />
      </DrillStateProvider>
    </Providers>,
  );
}

function mountLive(source: DrillSource, data: DataSource) {
  return render(
    <Providers dataSource={data} lightPorts={createFakeLightPorts()}>
      <LiveStateProvider>
        <DrillStateProvider session={session as never} loadConfig={async () => ON} createSource={() => source}>
          <Probe />
          <StepProbe />
        </DrillStateProvider>
      </LiveStateProvider>
    </Providers>,
  );
}

const flush = () => act(async () => vi.advanceTimersByTimeAsync(0));
const text = (id: string) => screen.getByTestId(id).textContent;
async function refresh() {
  fireEvent.click(screen.getByTestId("refresh"));
  await flush();
}

beforeEach(() => {
  vi.useFakeTimers();
  window.sessionStorage.clear();
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("fault-on notice (14.3, 14.4)", () => {
  it("shows when a Run first reaches injecting, not when the first read already shows injecting", async () => {
    const first = makeDrill([injecting]);
    mountPlain(first.source);
    await flush();
    expect(text("notice")).toBe("false");
    cleanup();

    const second = makeDrill([warming]);
    mountPlain(second.source);
    await flush();
    expect(text("notice")).toBe("false");
    second.current.runs = [injecting];
    await refresh();
    expect(text("notice")).toBe("true");
  });

  it("closes when the Run leaves injecting (14.4)", async () => {
    const drill = makeDrill([warming]);
    mountPlain(drill.source);
    await flush();
    drill.current.runs = [injecting];
    await refresh();
    expect(text("notice")).toBe("true");
    drill.current.runs = [doneEnded];
    await refresh();
    expect(text("notice")).toBe("false");
  });

  it("closes on a Socket `opened` (14.4)", async () => {
    const drill = makeDrill([warming]);
    const data = makeData({ timeline: [] });
    mountPlain(drill.source, data.source);
    await flush();
    drill.current.runs = [injecting];
    await refresh();
    expect(text("notice")).toBe("true");
    data.push(OPENED);
    await flush();
    expect(text("notice")).toBe("false");
  });
});

describe("failed-result popover request (15.6)", () => {
  it("counts up once when the same Run moves from active to done with `failed`", async () => {
    const drill = makeDrill([injecting]);
    mountPlain(drill.source);
    await flush();
    drill.current.runs = [doneFailed];
    await refresh();
    expect(text("result-req")).toBe("1");
    await refresh();
    expect(text("result-req")).toBe("1");
  });

  it("does not count when the first read already shows a failed Run, or the Run ended otherwise", async () => {
    const first = makeDrill([doneFailed]);
    mountPlain(first.source);
    await flush();
    expect(text("result-req")).toBe("0");
    cleanup();

    const second = makeDrill([injecting]);
    mountPlain(second.source);
    await flush();
    second.current.runs = [doneEnded];
    await refresh();
    expect(text("result-req")).toBe("0");
  });

  it("does not count while the Start_Dialog is open", async () => {
    const drill = makeDrill([injecting]);
    mountPlain(drill.source);
    await flush();
    fireEvent.click(screen.getByTestId("dialog-open"));
    drill.current.runs = [doneFailed];
    await refresh();
    expect(text("result-req")).toBe("0");
  });
});

describe("dismissal (15.2)", () => {
  it("is stored in sessionStorage by run id and read back by a new provider", async () => {
    mountPlain(makeDrill([doneEnded]).source);
    await flush();
    expect(text("dismissed")).toBe("");
    fireEvent.click(screen.getByTestId("dismiss"));
    expect(text("dismissed")).toBe("run-1");
    const stored = Object.values(window.sessionStorage).join("|");
    expect(stored).toContain("run-1");
    cleanup();

    mountPlain(makeDrill([doneEnded]).source);
    await flush();
    expect(text("dismissed")).toBe("run-1");
  });
});

describe("step-2 popover (13.3, 16.8, 16.9)", () => {
  it("an ack present at the baseline never opens it, store loaded before the first drill read", async () => {
    const runsGate = deferred();
    const drill = makeDrill([injecting], runsGate);
    mountLive(drill.source, makeData({ timeline: [OPENED, ACKED] }).source);
    await flush();
    runsGate.release();
    await flush();
    await refresh();
    expect(text("step")).toBe("i1:3");
    expect(text("running-req")).toBe("0");
  });

  it("an ack present at the baseline never opens it, store loaded after the first drill read", async () => {
    const openGate = deferred();
    const drill = makeDrill([injecting]);
    mountLive(drill.source, makeData({ timeline: [OPENED, ACKED], openGate }).source);
    await flush();
    expect(text("running-req")).toBe("0");
    openGate.release();
    await flush();
    await refresh();
    expect(text("step")).toBe("i1:3");
    expect(text("running-req")).toBe("0");
  });

  it("a later ack by Socket opens it once", async () => {
    const drill = makeDrill([injecting]);
    const data = makeData({ timeline: [OPENED] });
    mountLive(drill.source, data.source);
    await flush();
    expect(text("step")).toBe("i1:2");
    expect(text("running-req")).toBe("0");
    data.push(ACKED);
    await flush();
    expect(text("step")).toBe("i1:3");
    expect(text("running-req")).toBe("1");
    data.push(ACKED);
    await refresh();
    expect(text("running-req")).toBe("1");
  });
});
