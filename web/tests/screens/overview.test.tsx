/** Component tests for the Overview (control-room-ux task 8). Fixture source, fake light slot. */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Providers } from "../../src/app/Providers";
import type { IncidentSummary, Review, TimelineEvent } from "../../src/data/data-source";
import { createFixtureDataSource, type FixtureDataSource } from "../../src/data/fixture";
import { Overview } from "../../src/screens/overview";
import { labels, overviewText } from "../../src/text/ui-text";
import { createFakeLightPorts, readDisplayState } from "../support/fake-light-ports";
import { setViewportWidth } from "../support/viewport";

const WAIT = { 1: 20, 2: 20 } as const;

function renderOverview(
  source: FixtureDataSource,
  onSelect: (id: string) => void = () => undefined,
  wait: Readonly<Record<1 | 2, number>> = WAIT,
) {
  return render(
    <MantineProvider>
      <Providers dataSource={source} lightPorts={createFakeLightPorts()}>
        <Overview tierWaitSeconds={wait} onSelect={onSelect} />
      </Providers>
    </MantineProvider>,
  );
}

beforeEach(() => setViewportWidth(1280));
afterEach(cleanup);

const lightState = () => readDisplayState(screen.getByTestId("light-slot"));

const incident = (id: string, extra: Partial<IncidentSummary> = {}): IncidentSummary => ({
  incidentId: id,
  status: "open",
  level: 2,
  lightLevel: 2,
  summary: `Summary ${id}`,
  occurredAt: "2026-01-01T10:00:00.000Z",
  ...extra,
});

const base = (id: string): readonly TimelineEvent[] => [
  { incidentId: id, seq: 1, type: "opened", at: "2026-01-01T10:00:01.000Z", sourceOccurredAt: "2026-01-01T10:00:00.000Z" },
  { incidentId: id, seq: 2, type: "light_set", at: "2026-01-01T10:00:02.000Z", lightLevel: 2 },
];
const call = (id: string, tier: 1 | 2): TimelineEvent => ({
  incidentId: id,
  seq: 3,
  type: "call_requested",
  at: "2026-01-01T10:00:03.000Z",
  tier,
  name: "Primary",
  role: "primary",
});

const noLevelIncident: IncidentSummary = {
  incidentId: "inc-nolevel",
  status: "open",
  summary: "Incident without level",
  occurredAt: "2026-01-01T10:00:00.000Z",
};
const noLevelTimeline: readonly TimelineEvent[] = [
  { incidentId: "inc-nolevel", seq: 1, type: "opened", at: "2026-01-01T10:00:01.000Z", sourceOccurredAt: "2026-01-01T10:00:00.000Z" },
];

const quietReview: Review = { items: [] };

describe("quiet card (3.1, 3.3)", () => {
  it("shows the card and each empty sentence once, with no tiles and no repeated message", async () => {
    renderOverview(createFixtureDataSource({ incidents: [], timelines: {}, review: quietReview }));
    expect(await screen.findByText(overviewText.quietTitle)).toBeInTheDocument();
    expect(screen.getByText(overviewText.quietSub)).toBeInTheDocument();
    expect(screen.getAllByText(overviewText.emptyOpen)).toHaveLength(1);
    expect(screen.getAllByText(labels.noClosedIncidents)).toHaveLength(1);
    expect(screen.queryByText(labels.allQuiet)).not.toBeInTheDocument();
    expect(screen.queryByTestId("current-level")).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
  });
});

describe("stat tiles (3.2)", () => {
  it("shows the three tiles while an incident is open", async () => {
    renderOverview(createFixtureDataSource());
    await screen.findByTestId("open-list");
    expect(screen.getByTestId("current-level")).toHaveTextContent("Level 2 · Awake");
    const tiles = within(screen.getByTestId("overview-health"));
    expect(tiles.getByText(overviewText.tileOpen)).toBeInTheDocument();
    expect(tiles.getByText(overviewText.tileNotAcked)).toBeInTheDocument();
    expect(lightState()).toBe("2");
  });

  it("reads Offline in the level tile while the Socket is down and data is held", async () => {
    renderOverview(createFixtureDataSource({ connection: "disconnected" }));
    await screen.findByTestId("open-list");
    expect(screen.getByTestId("current-level")).toHaveTextContent(overviewText.tileOffline);
  });
});

describe("incident cards (4.1, 4.6)", () => {
  it("is one link per incident with no button inside, and opens the incident", async () => {
    const picked: string[] = [];
    renderOverview(createFixtureDataSource(), (id) => picked.push(id));
    const open = await screen.findByTestId("open-list");
    const card = within(open).getByRole("link");
    expect(within(card).getByText("Fixture alarm in ALARM")).toBeInTheDocument();
    expect(within(card).queryByRole("button")).not.toBeInTheDocument();
    expect(within(card).getByText(labels.notAcked)).toBeInTheDocument();
    expect(card).toHaveTextContent("Tier 1: Primary (primary)");
    fireEvent.click(card);
    expect(picked).toEqual(["inc-open-1"]);
  });
});

describe("Countdown_Figure (4.2 to 4.4, P3)", () => {
  const withCall = (tier: 1 | 2) =>
    createFixtureDataSource({
      incidents: [incident("a")],
      timelines: { a: [...base("a"), call("a", tier)] },
      review: quietReview,
    });
  const WAIT60 = { 1: 60, 2: 60 } as const;

  it("counts down to tier 2 at tier 1", async () => {
    renderOverview(withCall(1), undefined, WAIT60);
    const figure = await screen.findByTestId("countdown-a");
    expect(within(figure).getByTestId("countdown-value").textContent).toMatch(/^00:3\d$/);
    expect(within(figure).getByTestId("countdown-sentence")).toHaveTextContent(overviewText.untilTier2);
  });

  it("counts down to the end of the wait at tier 2", async () => {
    renderOverview(withCall(2), undefined, WAIT60);
    const figure = await screen.findByTestId("countdown-a");
    expect(within(figure).getByTestId("countdown-sentence")).toHaveTextContent(overviewText.untilWaitEnds);
  });

  it("waits at zero and never shows a negative value", async () => {
    // The call was 27 s before the fixture server time; the wait is 20 s.
    renderOverview(createFixtureDataSource());
    const figure = await screen.findByTestId("countdown-inc-open-1");
    expect(within(figure).getByTestId("countdown-value")).toHaveTextContent("00:00");
    expect(within(figure).getByTestId("countdown-sentence")).toHaveTextContent(overviewText.waitingForEscalation);
    expect(figure.textContent).not.toContain("-");
  });
});

describe("acked card (4.5, P4)", () => {
  it("shows who acked with the muted line, and no countdown", async () => {
    const acked: TimelineEvent = {
      incidentId: "a",
      seq: 4,
      type: "acked",
      at: "2026-01-01T10:00:10.000Z",
      tier: 1,
      name: "Primary",
      role: "primary",
      channel: "phone",
    };
    renderOverview(
      createFixtureDataSource({
        incidents: [incident("a")],
        timelines: { a: [...base("a"), call("a", 1), acked] },
        review: quietReview,
      }),
    );
    const line = await screen.findByTestId("acked-a");
    expect(line).toHaveTextContent("Acknowledged by Primary via Phone at");
    expect(line).toHaveTextContent(overviewText.noCountdownAcked);
    expect(screen.queryByTestId("countdown-a")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });
});

describe("Level 3 layout (5.3)", () => {
  it("shows the full-width card with its label, no tiles and no Recently closed", async () => {
    renderOverview(
      createFixtureDataSource({
        incidents: [incident("a", { level: 3, lightLevel: 3 })],
        timelines: {
          a: [
            ...base("a"),
            { incidentId: "a", seq: 3, type: "light_set", at: "2026-01-01T10:00:20.000Z", lightLevel: 3 },
            { ...call("a", 2), seq: 4 },
          ],
        },
      }),
    );
    const open = await screen.findByTestId("open-list");
    expect(within(open).getByText(overviewText.openIncidentLink)).toBeInTheDocument();
    expect(within(screen.getByTestId("overview-health")).queryByText(overviewText.tileNotAcked)).not.toBeInTheDocument();
    expect(screen.queryByText(overviewText.recentlyClosed)).not.toBeInTheDocument();
    expect(screen.queryByTestId("closed-list")).not.toBeInTheDocument();
  });
});

describe("Recently closed (3.4, 3.5)", () => {
  const review: Review = {
    items: [
      { incidentId: "c1", summary: "With level", occurredAt: "2026-01-01T08:00:00.000Z", level: 2, mttaSeconds: 59, mttrSeconds: 600, escalations: 0, channel: "web", tier: 1 },
      { incidentId: "c2", summary: "Without level", occurredAt: "2026-01-01T07:00:00.000Z", mttrSeconds: 90, escalations: 0 },
    ],
  };

  it("shows a table row with the level, or a dash without one, and 'no ack' without MTTA", async () => {
    renderOverview(createFixtureDataSource({ incidents: [], timelines: {}, review }));
    const table = await screen.findByTestId("closed-list");
    expect(within(within(table).getByTestId("closed-row-c1")).getByTestId("closed-level")).toHaveTextContent("2 · Awake");
    const second = within(table).getByTestId("closed-row-c2");
    expect(within(second).getByTestId("closed-level")).toHaveTextContent(overviewText.dash);
    expect(second).toHaveTextContent(labels.noAck);
  });

  it("shows row cards under 768 px with MTTA, MTTR and channel and no table", async () => {
    setViewportWidth(500);
    renderOverview(createFixtureDataSource({ incidents: [], timelines: {}, review }));
    const card = await screen.findByTestId("closed-row-c1");
    expect(card).toHaveTextContent("MTTA 00:59 · MTTR 10:00");
    expect(card).toHaveTextContent("Channel: Web");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("reads the review again when a closed event arrives", async () => {
    const source = createFixtureDataSource();
    let reads = 0;
    const counting: FixtureDataSource = {
      ...source,
      getReview: async (query) => {
        reads += 1;
        return source.getReview(query);
      },
    };
    renderOverview(counting);
    await screen.findByTestId("closed-list");
    const before = reads;
    act(() =>
      source.emit({ incidentId: "inc-open-1", seq: 4, type: "closed", at: "2026-01-01T10:05:00.000Z", sourceOccurredAt: "2026-01-01T10:05:00.000Z" }),
    );
    await waitFor(() => expect(reads).toBeGreaterThan(before));
  });
});

describe("incomplete notice (13.8)", () => {
  it("shows the notice only when the list is flagged incomplete", async () => {
    const source = createFixtureDataSource();
    const flagged: FixtureDataSource = {
      ...source,
      listIncidents: async (query) => {
        const r = await source.listIncidents(query);
        return r.ok ? { ok: true, value: { ...r.value, incomplete: true } } : r;
      },
    };
    const first = renderOverview(flagged);
    expect(await screen.findByTestId("incomplete-notice")).toBeInTheDocument();
    first.unmount();

    renderOverview(createFixtureDataSource());
    await screen.findByTestId("open-list");
    expect(screen.queryByTestId("incomplete-notice")).not.toBeInTheDocument();
  });
});

describe("incident without a level (13.7)", () => {
  it("shows no data in the card, the current level and the light", async () => {
    renderOverview(
      createFixtureDataSource({ incidents: [noLevelIncident], timelines: { "inc-nolevel": noLevelTimeline } }),
    );
    const open = await screen.findByTestId("open-list");
    expect(within(open).getByText(overviewText.levelBadgeNone)).toBeInTheDocument();
    expect(screen.getByTestId("current-level").textContent).toContain(labels.noData);
    expect(lightState()).toBe("no-data");
  });
});

describe("read failures (3.6, 3.7)", () => {
  it("first load failure shows one Alert with Retry and no Level tile", async () => {
    const source = createFixtureDataSource();
    const failing: FixtureDataSource = {
      ...source,
      listIncidents: async () => ({ ok: false, error: { kind: "network" } }),
    };
    renderOverview(failing);
    const alert = await screen.findByTestId("overview-error");
    expect(screen.getAllByText(labels.loadError)).toHaveLength(1);
    expect(within(alert).getByRole("button", { name: labels.retry })).toBeInTheDocument();
    expect(screen.queryByTestId("current-level")).not.toBeInTheDocument();
    expect(screen.queryByTestId("open-list")).not.toBeInTheDocument();
  });

  it("refresh failure keeps the held tiles and cards, shows the Alert above them and clears on retry", async () => {
    const base = createFixtureDataSource();
    let failing = false;
    const source: FixtureDataSource = {
      ...base,
      listIncidents: async (query) => (failing ? { ok: false, error: { kind: "network" } } : base.listIncidents(query)),
    };
    renderOverview(source);
    const list = await screen.findByTestId("open-list");

    failing = true;
    await act(async () => {
      source.setConnection("disconnected");
      source.setConnection("connected");
    });
    const alert = await screen.findByTestId("overview-error");
    expect(alert).toHaveTextContent(labels.loadError);
    expect(screen.getByTestId("open-list")).toBe(list);
    expect(screen.getByTestId("current-level")).toHaveTextContent("Level 2 · Awake");
    expect(alert.compareDocumentPosition(screen.getByTestId("overview-health")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(alert.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    failing = false;
    fireEvent.click(within(alert).getByRole("button", { name: labels.retry }));
    await waitFor(() => expect(screen.queryByTestId("overview-error")).not.toBeInTheDocument());
    expect(screen.getByTestId("open-list")).toBeInTheDocument();
  });
});
