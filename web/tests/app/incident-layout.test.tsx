/** Incident screen order, open Details and named focusable scroll boxes (control-room-drill 17.1, 17.2, 17.6). */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Providers } from "../../src/app/Providers";
import type { IncidentSummary, TimelineEvent } from "../../src/data/data-source";
import { createFixtureDataSource } from "../../src/data/fixture";
import { IncidentScreen } from "../../src/screens/incident";
import { labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";

const ID = "inc-open-1";

const opened = {
  incidentId: ID,
  seq: 1,
  at: "2026-01-01T10:00:01.000Z",
  type: "opened",
  sourceOccurredAt: "2026-01-01T10:00:00.000Z",
} as unknown as TimelineEvent;

const incident = (patch: Partial<IncidentSummary> = {}): IncidentSummary => ({
  incidentId: ID,
  status: "open",
  summary: "Checkout errors",
  occurredAt: "2026-01-01T10:00:00.000Z",
  ...patch,
});

const renderScreen = (patch: Partial<IncidentSummary>) =>
  render(
    <MantineProvider>
      <Providers
        dataSource={createFixtureDataSource({ incidents: [incident(patch)], timelines: { [ID]: [opened] } })}
        lightPorts={createFakeLightPorts()}
      >
        <IncidentScreen incidentId={ID} tierWaitSeconds={{ 1: 120, 2: 120 }} />
      </Providers>
    </MantineProvider>,
  );

const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("incident screen layout (17.1, 17.2, 17.6)", () => {
  it("puts the open Details card after the header and before Timeline and Context (17.1, 17.2)", async () => {
    renderScreen({ details: { burnRate: 14.4 } });
    const header = await screen.findByTestId("header-card");
    const details = await screen.findByTestId("details-card");
    const timeline = screen.getByRole("region", { name: labels.timeline });
    const context = await screen.findByTestId("context");

    expect(before(header, details)).toBe(true);
    expect(before(details, timeline)).toBe(true);
    expect(before(details, context)).toBe(true);
    expect(details.querySelector("details")).toHaveAttribute("open");
  });

  it("omits the Details card when the incident has no details (17.1)", async () => {
    renderScreen({});
    await screen.findByTestId("header-card");
    await screen.findByTestId("context");
    expect(screen.queryByTestId("details-card")).not.toBeInTheDocument();
  });

  it("makes each scroll box focusable and named after its section (17.6)", async () => {
    renderScreen({ details: { burnRate: 14.4 } });
    await screen.findByTestId("details-card");
    await screen.findAllByRole("region", { name: labels.logs });
    await screen.findAllByRole("region", { name: labels.cloudtrail });
    for (const name of [labels.details, labels.logs, labels.cloudtrail]) {
      const boxes = screen.getAllByRole("region", { name }).filter((el) => el.getAttribute("tabindex") === "0");
      expect(boxes.length, name).toBeGreaterThan(0);
      for (const box of boxes) expect(box).toHaveAttribute("aria-label", name);
    }
  });
});
