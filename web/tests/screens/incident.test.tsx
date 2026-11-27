/** Component tests for the Incident screen (task 11.8). Fixture source, fake light slot. */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Providers } from "../../src/app/Providers";
import type { ContextReply, IncidentSummary, TimelineEvent } from "../../src/data/data-source";
import { createFixtureDataSource, type FixtureDataSource, type FixtureOptions } from "../../src/data/fixture";
import { fixtureContext } from "../../src/data/fixture/fixture-data";
import { IncidentScreen } from "../../src/screens/incident";
import { formatTime } from "../../src/format";
import { labels } from "../../src/text/ui-text";
import { createFakeLightPorts, readDisplayState } from "../support/fake-light-ports";

const ID = "inc-open-1";

type ContextCall = { id: string; refresh: boolean };

/** Wraps a fixture source so tests can see every context request and ack. */
function spy(options: FixtureOptions = {}) {
  const base = createFixtureDataSource(options);
  const contextCalls: ContextCall[] = [];
  const acks: string[] = [];
  const source: FixtureDataSource = {
    ...base,
    getContext: (id, opts) => {
      contextCalls.push({ id, refresh: opts?.refresh === true });
      return base.getContext(id, opts);
    },
    ack: (request) => {
      acks.push(request.incidentId);
      return base.ack(request);
    },
  };
  return { source, contextCalls, acks };
}

function renderScreen(source: FixtureDataSource, incidentId = ID) {
  return render(
    <MantineProvider>
      <Providers dataSource={source} lightPorts={createFakeLightPorts()}>
        <IncidentScreen incidentId={incidentId} />
      </Providers>
    </MantineProvider>,
  );
}

const header = async () => screen.findByTestId("incident-summary");
const lightState = () => readDisplayState(within(screen.getByTestId("incident-light")).getByTestId("light-slot"));

const ev = (seq: number, e: Record<string, unknown>, id = ID) =>
  ({ incidentId: id, seq, at: `2026-01-01T10:00:0${seq}.000Z`, ...e }) as unknown as TimelineEvent;
const opened = (id = ID) => ev(1, { type: "opened", sourceOccurredAt: "2026-01-01T10:00:00.000Z" }, id);
const lightSet = (seq: number, lightLevel: number, id = ID) => ev(seq, { type: "light_set", lightLevel }, id);
const acked = (seq: number) =>
  ev(seq, { type: "acked", tier: 1, name: "Primary", role: "primary", channel: "web" });

const summaryOf = (id: string, status: "open" | "closed" = "open"): IncidentSummary => ({
  incidentId: id,
  status,
  summary: `Summary ${id}`,
  occurredAt: "2026-01-01T10:00:00.000Z",
});

const context = (patch: Partial<Omit<ContextReply, "incidentId">>): Omit<ContextReply, "incidentId"> => ({
  fetchedAt: fixtureContext.fetchedAt,
  window: fixtureContext.window,
  ...patch,
});

describe("inline light (17.6, 14.2)", () => {
  it("shows the Display_State of this incident's level only", async () => {
    const other = summaryOf("inc-other");
    renderScreen(
      createFixtureDataSource({
        incidents: [summaryOf(ID), other],
        timelines: {
          [ID]: [opened(), lightSet(2, 1)],
          "inc-other": [opened("inc-other"), lightSet(2, 3, "inc-other")],
        },
      }),
    );
    await header();
    await waitFor(() => expect(lightState()).toBe("1"));
  });

  it("shows no data when the incident has no level", async () => {
    renderScreen(createFixtureDataSource({ incidents: [summaryOf(ID)], timelines: { [ID]: [opened()] } }));
    await header();
    await waitFor(() => expect(lightState()).toBe("no-data"));
  });

  it("is rendered through the slot at 24 to 32 px", async () => {
    renderScreen(createFixtureDataSource());
    await header();
    const size = Number(within(screen.getByTestId("incident-light")).getByTestId("light-slot").getAttribute("data-size"));
    expect(size).toBeGreaterThanOrEqual(24);
    expect(size).toBeLessThanOrEqual(32);
  });
});

describe("log panel and sections (14.3, 14.4)", () => {
  it("hides the log panel when the reply has no logs", async () => {
    const { source, contextCalls } = spy({ context: context({ cloudtrail: fixtureContext.cloudtrail! }) });
    renderScreen(source);
    await screen.findByRole("region", { name: labels.cloudtrail });
    expect(screen.queryByRole("region", { name: labels.logs })).not.toBeInTheDocument();
    expect(contextCalls).toHaveLength(1);
  });

  it("shows a section error beside the other section that still renders", async () => {
    renderScreen(
      createFixtureDataSource({
        context: context({
          logs: { status: "error", lines: [] },
          cloudtrail: fixtureContext.cloudtrail!,
        }),
      }),
    );
    const logs = await screen.findByRole("region", { name: labels.logs });
    expect(within(logs).getByRole("alert")).toHaveTextContent(labels.sectionError);
    const trail = screen.getByRole("region", { name: labels.cloudtrail });
    expect(within(trail).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(trail).getByText(/UpdateFunctionConfiguration/)).toBeInTheDocument();
    expect(within(trail).getByText(labels.cloudtrailLag)).toBeInTheDocument();
  });
});

describe("Ack button (11.4)", () => {
  it("shows for an open incident without an acked event", async () => {
    renderScreen(createFixtureDataSource());
    expect(await screen.findByRole("button", { name: labels.ackButton })).toBeInTheDocument();
  });

  it("is hidden once the timeline holds an acked event", async () => {
    renderScreen(
      createFixtureDataSource({ incidents: [summaryOf(ID)], timelines: { [ID]: [opened(), acked(2)] } }),
    );
    await header();
    expect(screen.queryByRole("button", { name: labels.ackButton })).not.toBeInTheDocument();
  });

  it("is hidden for a closed incident", async () => {
    renderScreen(createFixtureDataSource(), "inc-closed-1");
    await header();
    expect(screen.queryByRole("button", { name: labels.ackButton })).not.toBeInTheDocument();
  });

  it("disappears when an acked event arrives live", async () => {
    const source = createFixtureDataSource();
    renderScreen(source);
    await screen.findByRole("button", { name: labels.ackButton });
    act(() => source.emit(acked(4)));
    await waitFor(() => expect(screen.queryByRole("button", { name: labels.ackButton })).not.toBeInTheDocument());
  });

  it("stays while the timeline holds no acked event, whatever the reply says", async () => {
    const { source, acks } = spy({ ackOutcome: { result: "acked", tier: 1, channel: "web" } });
    renderScreen(source);
    fireEvent.click(await screen.findByRole("button", { name: labels.ackButton }));
    await waitFor(() => expect(acks).toEqual([ID]));
    expect(await screen.findByRole("button", { name: labels.ackButton })).toBeInTheDocument();
  });
});

describe("ack notices (11.5, 11.10)", () => {
  it("shows the time when the timeline holds the acked event", async () => {
    const at = acked(2).at;
    // The acked event is in the timeline read after the reply; the button was shown from an earlier read.
    const base = createFixtureDataSource({ incidents: [summaryOf(ID)], timelines: { [ID]: [opened()] } });
    let reads = 0;
    const source: FixtureDataSource = {
      ...base,
      getIncident: async (id) => {
        reads += 1;
        const r = await base.getIncident(id);
        return r.ok && reads > 1 ? { ok: true, value: { ...r.value, timeline: [opened(), acked(2)] } } : r;
      },
      ack: async () => ({ result: "already_acked", tier: 1, channel: "web" }),
    };
    renderScreen(source);
    fireEvent.click(await screen.findByRole("button", { name: labels.ackButton }));
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(labels.alreadyAckedAt.replace("{time}", formatTime(at)));
  });

  it("shows the notice without a time when no acked event is known", async () => {
    const { source } = spy({ ackOutcome: { result: "already_acked", tier: 1, channel: "web" } });
    renderScreen(source);
    fireEvent.click(await screen.findByRole("button", { name: labels.ackButton }));
    const notice = await screen.findByRole("status");
    expect(notice).toHaveTextContent(labels.alreadyAckedNoTime);
    expect(notice.textContent).not.toMatch(/\{time\}/);
  });

  it("shows the not-waiting notice", async () => {
    renderScreen(createFixtureDataSource({ ackOutcome: { result: "not_waiting" } }));
    fireEvent.click(await screen.findByRole("button", { name: labels.ackButton }));
    expect(await screen.findByRole("status")).toHaveTextContent(labels.notWaiting);
  });
});

describe("context requests (14.3)", () => {
  it("requests once on open and again on refresh", async () => {
    const { source, contextCalls, acks } = spy();
    renderScreen(source);
    await screen.findByRole("region", { name: labels.logs });
    expect(contextCalls).toEqual([{ id: ID, refresh: false }]);

    // Acking and reconnecting refetch the incident but never the context.
    fireEvent.click(screen.getByRole("button", { name: labels.ackButton }));
    await waitFor(() => expect(acks).toHaveLength(1));
    await act(async () => {
      source.setConnection("disconnected");
      source.setConnection("connected");
    });
    expect(contextCalls).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: labels.refresh }));
    await waitFor(() => expect(contextCalls).toHaveLength(2));
    expect(contextCalls[1]).toEqual({ id: ID, refresh: true });
  });
});

describe("no remediation control (14.8)", () => {
  it("offers only ack, refresh and navigation controls and no links", async () => {
    renderScreen(createFixtureDataSource());
    await screen.findByRole("region", { name: labels.logs });
    const names = screen.getAllByRole("button").map((b) => b.textContent);
    expect(names.sort()).toEqual([labels.ackButton, labels.refresh].sort());
    expect(screen.queryAllByRole("link")).toHaveLength(0);
    expect(screen.queryByText(/runbook|remediat|restart|rollback|stop/i)).not.toBeInTheDocument();
  });
});
