/** Component tests for the Review screen (task 11.9). Fixture source, no session. */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { setViewportWidth } from "../support/viewport";
import { Providers } from "../../src/app/Providers";
import type { Review } from "../../src/data/data-source";
import { createFixtureDataSource } from "../../src/data/fixture";
import { ReviewScreen } from "../../src/screens/review/ReviewScreen";
import { labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";

function renderReview(review?: Review) {
  const source = createFixtureDataSource(review === undefined ? {} : { review });
  return render(
    <MantineProvider>
      <Providers dataSource={source} lightPorts={createFakeLightPorts()}>
        <ReviewScreen />
      </Providers>
    </MantineProvider>,
  );
}

const mixed: Review = {
  averageMttaSeconds: 90,
  averageMttrSeconds: 725,
  items: [
    { incidentId: "inc-a", summary: "Acked incident", occurredAt: "2026-01-01T10:00:00.000Z", mttaSeconds: 59, mttrSeconds: 600, escalations: 1, channel: "phone", tier: 2 },
    { incidentId: "inc-b", summary: "Unacked incident", occurredAt: "2026-01-02T10:00:00.000Z", mttrSeconds: 120, escalations: 2 },
  ],
};

describe("Review averages (15.1, 15.2)", () => {
  it("shows the averages above the list", async () => {
    renderReview(mixed);
    const list = await screen.findByTestId("review-list");
    const averages = screen.getByTestId("review-averages");
    expect(averages.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByTestId("avg-mtta").textContent).toBe("01:30");
    expect(screen.getByTestId("avg-mttr").textContent).toBe("12:05");
  });

  it("shows each incident's metrics and channel", async () => {
    renderReview(mixed);
    const row = await screen.findByTestId("closed-row-inc-a");
    expect(within(row).getByTestId("mtta").textContent).toBe("00:59");
    expect(within(row).getByTestId("mttr").textContent).toBe("10:00");
    expect(within(row).getByTestId("escalations").textContent).toBe("1");
    expect(within(row).getByTestId("channel").textContent).toBe(labels.channelNames.phone);
  });
});

describe("Review without ack (15.3)", () => {
  it("shows 'no ack' for an incident without MTTA and for an absent average", async () => {
    renderReview({ items: [mixed.items[1]!], averageMttrSeconds: 120 });
    const row = await screen.findByTestId("closed-row-inc-b");
    expect(within(row).getByTestId("mtta").textContent).toBe(labels.noAck);
    expect(within(row).getByTestId("channel").textContent).toBe(labels.dash);
    expect(within(row).getByTestId("tier").textContent).toBe(labels.dash);
    expect(screen.getByTestId("avg-mtta").textContent).toBe(labels.dash);
  });
});

describe("Review tiles and states (10.1, 10.2, 10.6)", () => {
  it("shows the closed count and a table with the eight columns", async () => {
    renderReview(mixed);
    await screen.findByTestId("review-list");
    expect(screen.getByTestId("closed-count").textContent).toBe("2");
    const heads = screen.getAllByRole("columnheader").map((h) => h.textContent);
    expect(heads).toEqual([
      labels.when, labels.summary, labels.mtta, labels.mttr, labels.escalations, labels.channel, labels.tier, labels.drillLabel,
    ]);
    expect(screen.getByTestId("review-screen").querySelector("h1")).toBeNull();
  });

  it("shows dashes for both averages and the empty text with no incidents", async () => {
    renderReview({ items: [] });
    expect(await screen.findByText(labels.noClosedIncidents)).toBeInTheDocument();
    expect(screen.getByTestId("avg-mtta").textContent).toBe(labels.dash);
    expect(screen.getByTestId("avg-mttr").textContent).toBe(labels.dash);
    expect(screen.getByTestId("closed-count").textContent).toBe("0");
  });
});

describe("Review row select (10.5)", () => {
  it("opens the Incident screen for the selected row", async () => {
    const picked: string[] = [];
    const source = createFixtureDataSource({ review: mixed });
    render(
      <MantineProvider>
        <Providers dataSource={source} lightPorts={createFakeLightPorts()}>
          <ReviewScreen onSelect={(id) => picked.push(id)} />
        </Providers>
      </MantineProvider>,
    );
    const row = await screen.findByTestId("closed-row-inc-b");
    fireEvent.click(within(row).getByTestId("closed-summary"));
    expect(picked).toEqual(["inc-b"]);
    fireEvent.click(within(screen.getByTestId("closed-row-inc-a")).getByText("Acked incident"));
    expect(picked).toEqual(["inc-b", "inc-a"]);
  });
});

describe("Review under 768 px (10.3)", () => {
  afterEach(() => setViewportWidth(1280));

  it("shows row cards without Escalations, Tier and Drill", async () => {
    setViewportWidth(390);
    renderReview(mixed);
    const card = await screen.findByTestId("closed-row-inc-b");
    expect(within(card).getByTestId("metrics").textContent).toBe(`MTTA ${labels.noAck} · MTTR 02:00`);
    expect(within(card).getByTestId("channel-line").textContent).toBe(`Channel: ${labels.dash}`);
    expect(within(card).queryByTestId("escalations")).toBeNull();
    expect(within(card).queryByTestId("tier")).toBeNull();
    expect(within(card).queryByTestId("drill-label-cell")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.queryByTestId("drill-label-header")).toBeNull();
  });
});

describe("Review placeholders (15.4)", () => {
  it("has one empty Autopsy slot and one empty drill label column", async () => {
    renderReview(mixed);
    await screen.findByTestId("review-list");
    const slots = screen.getAllByLabelText(labels.autopsy);
    expect(slots).toHaveLength(1);
    expect(slots[0]).toBeEmptyDOMElement();
    expect(screen.getAllByTestId("drill-label-header")).toHaveLength(1);
    const cells = screen.getAllByTestId("drill-label-cell");
    expect(cells).toHaveLength(mixed.items.length);
    for (const cell of cells) expect(cell).toBeEmptyDOMElement();
  });

  it("keeps the Autopsy slot and shows the empty text with no incidents", async () => {
    renderReview({ items: [] });
    expect(await screen.findByText(labels.noClosedIncidents)).toBeInTheDocument();
    expect(screen.getByTestId("autopsy-slot")).toBeEmptyDOMElement();
  });
});
