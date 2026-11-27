/** Incident screen: header card, notices and context states (control-room-ux 5.5, 6.x, 7.x). */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { Providers } from "../../src/app/Providers";
import type { ContextReply, IncidentSummary, TimelineEvent } from "../../src/data/data-source";
import { createFixtureDataSource, type FixtureDataSource, type FixtureOptions } from "../../src/data/fixture";
import { fixtureContext } from "../../src/data/fixture/fixture-data";
import { formatTime } from "../../src/format";
import { IncidentScreen } from "../../src/screens/incident";
import { incidentText, labels, overviewText } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";

const ID = "inc-open-1";

const renderScreen = (source: FixtureDataSource) =>
  render(
    <MantineProvider>
      <Providers dataSource={source} lightPorts={createFakeLightPorts()}>
        <IncidentScreen incidentId={ID} tierWaitSeconds={{ 1: 120, 2: 120 }} />
      </Providers>
    </MantineProvider>,
  );

const ev = (seq: number, e: Record<string, unknown>) =>
  ({ incidentId: ID, seq, at: `2026-01-01T10:00:0${seq}.000Z`, ...e }) as unknown as TimelineEvent;
const opened = ev(1, { type: "opened", sourceOccurredAt: "2026-01-01T10:00:00.000Z" });
const acked = ev(2, { type: "acked", tier: 1, name: "Primary", role: "primary", channel: "web" });

const incident = (patch: Partial<IncidentSummary> = {}): IncidentSummary => ({
  incidentId: ID,
  status: "open",
  summary: "Checkout errors",
  occurredAt: "2026-01-01T10:00:00.000Z",
  ...patch,
});

const ctx = (patch: Partial<Omit<ContextReply, "incidentId">>): FixtureOptions["context"] => ({
  fetchedAt: fixtureContext.fetchedAt,
  window: fixtureContext.window,
  ...patch,
});

const line = (at: string, message: string) => ({ at, message, group: "/aws/lambda/checkout" });
const trailEvent = (at: string) => ({
  at,
  eventName: "UpdateFunctionConfiguration",
  eventSource: "lambda.amazonaws.com",
  resources: ["checkout"],
  actor: "someone",
});

describe("context section states (7.1, 7.2)", () => {
  it("shows Partial on logs and renders CloudTrail beside it", async () => {
    renderScreen(
      createFixtureDataSource({
        context: ctx({ logs: { status: "partial", lines: [line("2026-01-01T10:00:01.000Z", "boom")] }, cloudtrail: fixtureContext.cloudtrail! }),
      }),
    );
    const logs = await screen.findByRole("region", { name: labels.logs });
    expect(within(logs).getByTestId("section-badge")).toHaveTextContent(labels.sectionPartial);
    expect(within(logs).queryByText(labels.sectionError)).not.toBeInTheDocument();
    expect(within(screen.getByRole("region", { name: labels.cloudtrail })).getByText(/UpdateFunctionConfiguration/)).toBeInTheDocument();
  });

  it("shows Throttled on CloudTrail", async () => {
    renderScreen(createFixtureDataSource({ context: ctx({ logs: fixtureContext.logs!, cloudtrail: { status: "throttled", events: [] } }) }));
    const trail = await screen.findByRole("region", { name: labels.cloudtrail });
    expect(within(trail).getByTestId("section-badge")).toHaveTextContent(labels.sectionThrottled);
    expect(screen.getByRole("region", { name: labels.logs })).toBeInTheDocument();
  });

  it("shows Error and 'Couldn't load.' on a failed section only", async () => {
    renderScreen(
      createFixtureDataSource({ context: ctx({ logs: fixtureContext.logs!, cloudtrail: { status: "error", events: [] } }) }),
    );
    const trail = await screen.findByRole("region", { name: labels.cloudtrail });
    expect(within(trail).getByTestId("section-badge")).toHaveTextContent(incidentText.badgeError);
    expect(within(trail).getByRole("alert")).toHaveTextContent(labels.sectionError);
    expect(within(screen.getByRole("region", { name: labels.logs })).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("omits the log panel when the reply has no logs", async () => {
    renderScreen(createFixtureDataSource({ context: ctx({ cloudtrail: fixtureContext.cloudtrail! }) }));
    await screen.findByRole("region", { name: labels.cloudtrail });
    expect(screen.queryByRole("region", { name: labels.logs })).not.toBeInTheDocument();
  });

  it("shows one muted line for another account and no sections", async () => {
    renderScreen(createFixtureDataSource({ context: ctx({ skipped: "other_account" }) }));
    expect(await screen.findByTestId("other-account")).toHaveTextContent(labels.skippedOtherAccount);
    expect(screen.queryByRole("region", { name: labels.logs })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: labels.cloudtrail })).not.toBeInTheDocument();
  });

  it("shows CloudTrail as a table with its five columns", async () => {
    renderScreen(createFixtureDataSource());
    const trail = await screen.findByRole("region", { name: labels.cloudtrail });
    const heads = within(trail).getAllByRole("columnheader").map((h) => h.textContent);
    expect(heads).toEqual([
      incidentText.colTime,
      incidentText.colEvent,
      incidentText.colService,
      incidentText.colActor,
      incidentText.colResource,
    ]);
  });
});

describe("log lines (6.6)", () => {
  it("shows the group per line, 20 rows, then Show all (n)", async () => {
    const lines = Array.from({ length: 25 }, (_, i) => line("2026-01-01T10:00:01.000Z", `error ${i}`));
    renderScreen(createFixtureDataSource({ context: ctx({ logs: { status: "ok", lines } }) }));
    const logs = await screen.findByRole("region", { name: labels.logs });
    expect(within(logs).getAllByTestId("log-line")).toHaveLength(20);
    expect(within(logs).getAllByText("/aws/lambda/checkout")).toHaveLength(20);
    fireEvent.click(within(logs).getByRole("button", { name: "Show all (25)" }));
    expect(within(logs).getAllByTestId("log-line")).toHaveLength(25);
    expect(within(logs).queryByRole("button", { name: /Show all/ })).not.toBeInTheDocument();
  });
});

describe("time zone (6.8, P11)", () => {
  const original = process.env["TZ"];
  afterEach(() => {
    if (original === undefined) delete process.env["TZ"];
    else process.env["TZ"] = original;
  });

  it("shows a log line and a CloudTrail event of one UTC instant at the same time", async () => {
    process.env["TZ"] = "Asia/Ho_Chi_Minh";
    const at = "2026-01-01T10:02:00.000Z";
    renderScreen(
      createFixtureDataSource({
        context: ctx({ logs: { status: "ok", lines: [line(at, "boom")] }, cloudtrail: { status: "ok", events: [trailEvent(at)] } }),
      }),
    );
    const logs = await screen.findByRole("region", { name: labels.logs });
    const trail = screen.getByRole("region", { name: labels.cloudtrail });
    const logTime = logs.querySelector("time")!.textContent;
    const trailTime = trail.querySelector("time")!.textContent;
    expect(logTime).toBe(trailTime);
    expect(logTime).toBe(formatTime(at));
  });
});

describe("details (6.9)", () => {
  it("shows details collapsed, as received, under the raw label", async () => {
    const { container } = renderScreen(
      createFixtureDataSource({ incidents: [incident({ details: { burnRate: 14.4 } })], timelines: { [ID]: [opened] } }),
    );
    await screen.findByText(labels.details);
    const panel = container.querySelector("details")!;
    expect(panel.open).toBe(false);
    expect(panel.textContent).toContain("14.4");
  });

  it("shows the fetch time with Refresh", async () => {
    renderScreen(createFixtureDataSource());
    expect(await screen.findByTestId("fetched-at")).toHaveTextContent(formatTime(fixtureContext.fetchedAt));
    expect(screen.getByRole("button", { name: labels.refresh })).toBeInTheDocument();
  });
});

describe("header card and ack (6.1 to 6.4)", () => {
  it("shows the breadcrumb, no h1, and Acknowledging… while the request runs", async () => {
    const base = createFixtureDataSource();
    const source: FixtureDataSource = { ...base, ack: () => new Promise(() => undefined) };
    renderScreen(source);
    const button = await screen.findByRole("button", { name: labels.ackButton });
    expect(screen.getByTestId("breadcrumb")).toHaveTextContent(`${labels.overview}/${labels.incident}`);
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    fireEvent.click(button);
    expect(await screen.findByRole("button", { name: incidentText.acking })).toBeDisabled();
  });

  it("shows the countdown while waiting, with the Tier sentence", async () => {
    renderScreen(createFixtureDataSource());
    const figure = await screen.findByTestId("incident-countdown");
    expect(figure).toHaveTextContent(overviewText.untilTier2);
  });

  it("once acked shows who, the muted line, no button and no countdown", async () => {
    renderScreen(createFixtureDataSource({ incidents: [incident()], timelines: { [ID]: [opened, acked] } }));
    const line = await screen.findByTestId("acked-line");
    expect(line).toHaveTextContent("Acknowledged by Primary via Web at");
    expect(line).toHaveTextContent(overviewText.noCountdownAcked);
    expect(screen.queryByRole("button", { name: labels.ackButton })).not.toBeInTheDocument();
    expect(screen.queryByTestId("incident-countdown")).not.toBeInTheDocument();
  });

  it("shows the notice under the button and as calm text, not an alert", async () => {
    renderScreen(createFixtureDataSource({ ackOutcome: { result: "not_waiting" } }));
    fireEvent.click(await screen.findByRole("button", { name: labels.ackButton }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(labels.notWaiting));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("one-column order (6.10, 5.5)", () => {
  it("puts the Ack button before the Timeline and the context", async () => {
    renderScreen(createFixtureDataSource());
    const button = await screen.findByRole("button", { name: labels.ackButton });
    const timeline = screen.getByRole("region", { name: labels.timeline });
    const context = screen.getByTestId("context");
    const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(button, timeline)).toBe(true);
    expect(before(timeline, context)).toBe(true);
  });

  it("shows the Timeline newest first with the latest row in status-line colors", async () => {
    renderScreen(createFixtureDataSource());
    await screen.findByRole("region", { name: labels.timeline });
    const rows = await screen.findAllByTestId("timeline-row");
    expect(rows[0]!.getAttribute("data-latest")).toBe("true");
    expect(rows[rows.length - 1]!.getAttribute("data-latest")).toBe("false");
    // The time sits on its own line above the event text.
    expect(rows[0]!.querySelector("time")).not.toBeNull();
  });
});
