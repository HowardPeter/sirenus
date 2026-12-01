/**
 * `/incidents`, the redirect and the Empty_Incident_Screen (control-room-ux task 10; requirements
 * 8.1 to 8.8, 9.1 to 9.3; P5, P6). Renders the real App with the fixture source.
 */
import "../support/jsdom-stubs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App, type AppDeps } from "../../src/app/App";
import type { Session, SessionState } from "../../src/auth/session";
import type { WebConfig } from "../../src/config/load";
import type { DataSource, IncidentSummary, TimelineEvent } from "../../src/data/data-source";
import { createFixtureDataSource, type FixtureDataSource, type FixtureOptions } from "../../src/data/fixture";
import { IncidentRoute } from "../../src/screens/incident/IncidentRoute";
import { incidentText, labels } from "../../src/text/ui-text";
import { createFakeLightPorts, readDisplayState } from "../support/fake-light-ports";

const config: WebConfig = {
  region: "us-east-1",
  apiUrl: "https://api.example.test",
  wsUrl: "wss://ws.example.test",
  userPoolId: "us-east-1_abc",
  userPoolClientId: "client",
  cognitoDomain: "auth.example.test",
  tier1WaitSeconds: 90,
  tier2WaitSeconds: 60,
};
const SIGNED_IN: SessionState = { status: "signed_in", groups: [] };
const session = (): Session => ({
  start: async () => SIGNED_IN,
  getState: () => SIGNED_IN,
  subscribe: () => () => {},
  getAccessToken: () => "token",
  isDemoUser: () => false,
  getDisplayName: () => "Signed in",
  signIn: async () => {},
  signOut: async () => {},
  dispose: () => {},
});

const high: IncidentSummary = {
  incidentId: "inc-high",
  status: "open",
  level: 2,
  lightLevel: 2,
  summary: "High",
  occurredAt: "2026-01-01T10:00:00.000Z",
  source: { kind: "cloudwatch-alarm", ref: "a" },
};
const low: IncidentSummary = { ...high, incidentId: "inc-low", level: 1, lightLevel: 1, summary: "Low" };
const opened = (id: string): TimelineEvent =>
  ({ incidentId: id, seq: 1, type: "opened", at: "2026-01-01T10:00:01.000Z", sourceOccurredAt: "2026-01-01T10:00:00.000Z" }) as unknown as TimelineEvent;
const lightSet = (id: string, level: number): TimelineEvent =>
  ({ incidentId: id, seq: 2, type: "light_set", at: "2026-01-01T10:00:02.000Z", lightLevel: level }) as unknown as TimelineEvent;
const timelines = (...incidents: IncidentSummary[]) =>
  Object.fromEntries(incidents.map((i) => [i.incidentId, [opened(i.incidentId), lightSet(i.incidentId, i.level ?? 0)]]));

interface Spy {
  readonly source: FixtureDataSource;
  readonly contextCalls: string[];
}
/** A fixture source that records context requests; `override` replaces methods. */
function makeSource(options: FixtureOptions, override: Partial<DataSource> = {}): Spy {
  const base = createFixtureDataSource(options);
  const contextCalls: string[] = [];
  const source: FixtureDataSource = {
    ...base,
    getContext: (id, opts) => {
      contextCalls.push(id);
      return base.getContext(id, opts);
    },
    ...override,
  };
  return { source, contextCalls };
}

function renderAt(pathname: string, source: FixtureDataSource) {
  window.history.replaceState(null, "", pathname);
  const deps: AppDeps = {
    loadConfig: async () => ({ status: "ready", config }),
    createSession: session,
    createDataSource: () => source,
    lightPorts: createFakeLightPorts(),
    renderScreen: (route, _config, navigate) =>
      route.kind === "incident" || route.kind === "incidents" ? (
        <IncidentRoute {...(route.kind === "incident" ? { incidentId: route.id } : {})} navigate={navigate} />
      ) : (
        <div data-testid="other-screen" />
      ),
    pathname,
  };
  render(<App deps={deps} />);
}

const lightOf = () => readDisplayState(within(screen.getByTestId("incident-light")).getByTestId("light-slot"));

afterEach(() => window.history.replaceState(null, "", "/"));

describe("empty Incident screen (8.4, 9.1 to 9.3)", () => {
  it("shows the empty header card, empty sections, no Ack, no context request, light 0", async () => {
    const { source, contextCalls } = makeSource({ incidents: [], timelines: {} });
    renderAt("/incidents", source);
    expect(await screen.findByTestId("empty-sentence")).toHaveTextContent(incidentText.noOpenSentence);
    expect(screen.getByTestId("empty-title")).toHaveTextContent(incidentText.noOpenTitle);
    expect(screen.getByTestId("empty-timeline")).toHaveTextContent(incidentText.noEvents);
    expect(screen.getByTestId("context-placeholder")).toHaveTextContent(incidentText.contextPlaceholder);
    expect(screen.queryByRole("button", { name: labels.ackButton })).not.toBeInTheDocument();
    expect(screen.queryByTestId("incident-countdown")).not.toBeInTheDocument();
    expect(contextCalls).toEqual([]);
    expect(lightOf()).toBe("0");
  });

  it("opens Incident review from the button", async () => {
    renderAt("/incidents", makeSource({ incidents: [], timelines: {} }).source);
    fireEvent.click(await screen.findByRole("button", { name: incidentText.goToReview }));
    expect(window.location.pathname).toBe("/review");
  });

  it("shows a Skeleton in place of the sentence while the list has not loaded (8.5)", async () => {
    const { source, contextCalls } = makeSource({}, { listIncidents: () => new Promise(() => {}) });
    renderAt("/incidents", source);
    expect(await screen.findByTestId("header-skeleton")).toBeInTheDocument();
    expect(screen.queryByTestId("empty-sentence")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: labels.ackButton })).not.toBeInTheDocument();
    expect(screen.getByTestId("empty-timeline")).toHaveTextContent(incidentText.noEvents);
    expect(contextCalls).toEqual([]);
    expect(lightOf()).toBe("no-data");
  });

  it("shows the error Alert with Retry in place of the sentence when the read failed (8.6)", async () => {
    const { source, contextCalls } = makeSource(
      {},
      { listIncidents: async () => ({ ok: false, error: { kind: "network" } }) },
    );
    renderAt("/incidents", source);
    const alert = await screen.findByTestId("empty-error");
    expect(alert).toHaveTextContent(labels.loadError);
    expect(within(alert).getByRole("button", { name: labels.retry })).toBeInTheDocument();
    expect(screen.queryByTestId("empty-sentence")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: labels.ackButton })).not.toBeInTheDocument();
    expect(contextCalls).toEqual([]);
  });

  it("shows the offline text and the offline light when data is held and the Socket is down (8.7)", async () => {
    const { source, contextCalls } = makeSource({ incidents: [], timelines: {}, connection: "disconnected" });
    renderAt("/incidents", source);
    expect(await screen.findByTestId("empty-offline")).toHaveTextContent(labels.offlineNotice);
    expect(screen.queryByTestId("empty-sentence")).not.toBeInTheDocument();
    expect(screen.queryByTestId("empty-error")).not.toBeInTheDocument();
    expect(contextCalls).toEqual([]);
    expect(lightOf()).toBe("offline");
  });
});

describe("redirect to the first-ranked incident (8.1 to 8.3, P5)", () => {
  it("replaces the URL with the highest-level incident without adding a history entry", async () => {
    const { source } = makeSource({ incidents: [low, high], timelines: timelines(low, high) });
    window.history.replaceState(null, "", "/review");
    const before = window.history.length;
    renderAt("/incidents", source);
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/inc-high"));
    expect(await screen.findByTestId("incident-summary")).toHaveTextContent("High");
    expect(window.history.length).toBe(before);
  });

  it("redirects when an incident appears while the empty screen is shown", async () => {
    const incidents: IncidentSummary[] = [];
    const tl: Record<string, readonly TimelineEvent[]> = {};
    const { source } = makeSource({ incidents, timelines: tl });
    renderAt("/incidents", source);
    await screen.findByTestId("empty-sentence");
    incidents.push(high);
    tl["inc-high"] = [opened("inc-high"), lightSet("inc-high", 2)];
    act(() => source.emit(opened("inc-high")));
    await waitFor(() => expect(window.location.pathname).toBe("/incidents/inc-high"));
    expect(await screen.findByTestId("incident-summary")).toHaveTextContent("High");
  });
});

describe("unknown incident id (8.8, P6)", () => {
  it("shows 'Incident not found.' with no load error, no Ack and no context request", async () => {
    const { source, contextCalls } = makeSource({ incidents: [high], timelines: timelines(high) });
    renderAt("/incidents/nope", source);
    expect(await screen.findByTestId("empty-title")).toHaveTextContent(incidentText.notFound);
    expect(screen.queryByTestId("empty-error")).not.toBeInTheDocument();
    expect(screen.queryByText(labels.loadError)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: labels.ackButton })).not.toBeInTheDocument();
    expect(screen.getByTestId("empty-timeline")).toHaveTextContent(incidentText.noEvents);
    expect(contextCalls).toEqual([]);
    expect(window.location.pathname).toBe("/incidents/nope");
  });
});

describe("Top_Bar on the empty Incident screen (2.1, 2.2)", () => {
  it("shows the quiet status line, Updated {time} and the link chip", async () => {
    renderAt("/incidents", makeSource({ incidents: [], timelines: {} }).source);
    // The element exists at once with "Loading…"; the quiet text arrives when the first list read resolves.
    const line = await screen.findByTestId("status-line");
    await waitFor(() => expect(line).toHaveTextContent(labels.allQuiet));
    expect(screen.getByTestId("link-chip")).toBeInTheDocument();
    expect(await screen.findByTestId("updated-at")).toBeInTheDocument();
  });
});
