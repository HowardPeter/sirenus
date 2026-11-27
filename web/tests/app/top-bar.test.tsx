/**
 * Top_Bar on every screen and the Incident-screen status line (control-room-ux task 7;
 * requirements 2.1, 2.3, 2.4). Renders the real App with the fixture source and a stub screen.
 * `/incidents` (no id) is not routable yet (task 10), so it is not covered here.
 */
import "../support/jsdom-stubs";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App, type AppDeps } from "../../src/app/App";
import type { Session, SessionState } from "../../src/auth/session";
import type { WebConfig } from "../../src/config/load";
import type { IncidentSummary, TimelineEvent } from "../../src/data/data-source";
import { createFixtureDataSource } from "../../src/data/fixture";
import { labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";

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
const timelines: Record<string, readonly TimelineEvent[]> = {
  "inc-high": [
    { incidentId: "inc-high", seq: 1, type: "opened", at: "2026-01-01T10:00:01.000Z", sourceOccurredAt: "2026-01-01T10:00:00.000Z" },
    { incidentId: "inc-high", seq: 2, type: "call_requested", at: "2026-01-01T10:00:03.000Z", tier: 1, name: "Primary", role: "primary" },
  ],
  "inc-low": [
    { incidentId: "inc-low", seq: 1, type: "opened", at: "2026-01-01T10:00:01.000Z", sourceOccurredAt: "2026-01-01T10:00:00.000Z" },
    { incidentId: "inc-low", seq: 2, type: "light_set", at: "2026-01-01T10:00:02.000Z", lightLevel: 1 },
  ],
};

function renderAt(pathname: string) {
  const deps: AppDeps = {
    loadConfig: async () => ({ status: "ready", config }),
    createSession: session,
    createDataSource: () => createFixtureDataSource({ incidents: [high, low], timelines }),
    lightPorts: createFakeLightPorts(),
    renderScreen: () => <div data-testid="screen" />,
    pathname,
  };
  render(<App deps={deps} />);
}

afterEach(() => window.history.replaceState(null, "", "/"));

describe("Top_Bar on every screen (2.1)", () => {
  it.each([
    ["Overview", "/"],
    ["Incident", "/incidents/inc-high"],
    ["Review", "/review"],
  ])("%s shows the status line, Updated {time} and the link chip", async (_name, path) => {
    renderAt(path);
    const line = await screen.findByTestId("status-line");
    expect(screen.getByTestId("link-chip")).toBeInTheDocument();
    expect(await screen.findByTestId("updated-at")).toHaveTextContent(labels.updated.replace("{time}", "").trim());
    expect(line.textContent).not.toBe("");
  });
});

describe("Status_Line event (2.3, 2.4)", () => {
  it("shows the latest event of the first-ranked incident outside the Incident screen", async () => {
    renderAt("/review");
    expect(await screen.findByText(/^Called Primary \(primary\)/)).toBeInTheDocument();
  });

  it("shows the viewed incident's own latest event on the Incident screen", async () => {
    renderAt("/incidents/inc-low");
    expect(await screen.findByText(/^Light set to level 1/)).toBeInTheDocument();
    expect(screen.queryByText(/^Called Primary/)).not.toBeInTheDocument();
  });
});
