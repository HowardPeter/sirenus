/** Fixture mode (requirements 12.1 to 12.4): every Scenario renders; unknown names fall back to `quiet`. */
import "../support/jsdom-stubs";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../../src/app/App";
import { createScenario, resolveScenarioName, SCENARIOS, type ScenarioName } from "../../src/data/fixture/scenarios";
import { createFixtureDeps } from "../../src/fixture/fixture-deps";
import { createStubSession } from "../../src/fixture/stub-session";
import { createFakeLightPorts } from "../support/fake-light-ports";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const STEP_MS = 30;

function renderScenario(name: string, pathname = "/", onSignOut = () => undefined) {
  const scenario = createScenario(name, { stepMs: STEP_MS });
  const stop = scenario.start();
  const deps = { ...createFixtureDeps(scenario, onSignOut), lightPorts: createFakeLightPorts(), pathname };
  render(<App deps={deps} />);
  return { scenario, stop };
}

/** Scenarios that open on the Overview with one open incident. */
const OPEN: readonly ScenarioName[] = ["level2-waiting", "level2-acked", "level3", "tier2-zero", "offline", "refresh-error"];

describe("every Scenario renders (12.2)", () => {
  for (const name of SCENARIOS) {
    it(name, async () => {
      const { stop } = renderScenario(name);
      await screen.findByTestId("status-line");
      if (OPEN.includes(name)) expect(await screen.findByTestId("open-list")).toBeInTheDocument();
      if (name === "offline") {
        await waitFor(() => expect(screen.getByTestId("link-chip")).toHaveAttribute("data-state", "disconnected"));
      }
      if (name === "load-error") expect(await screen.findByTestId("overview-error")).toBeInTheDocument();
      stop();
    });
  }

  it("review scenarios render the Review screen", async () => {
    for (const name of ["review-many", "review-empty"]) {
      const { stop } = renderScenario(name, "/review");
      expect(await screen.findByTestId("review-screen")).toBeInTheDocument();
      stop();
      cleanup();
    }
  });

  it("an incident route renders for a Scenario with that incident", async () => {
    const { stop } = renderScenario("level2-waiting", "/incidents/inc-open-1");
    await screen.findByTestId("status-line");
    stop();
  });
});

describe("refresh-error (12.3, 3.7)", () => {
  it("keeps the held card and shows the Alert above it after the failed read", async () => {
    const { stop } = renderScenario("refresh-error");
    const list = await screen.findByTestId("open-list");
    const alert = await screen.findByTestId("overview-error");
    expect(screen.getByTestId("open-list")).toBe(list);
    expect(alert.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    stop();
  });
});

describe("fallback and live (12.2, 12.4)", () => {
  it("an unknown or missing name falls back to quiet", () => {
    expect(resolveScenarioName("no-such-scenario")).toBe("quiet");
    expect(resolveScenarioName(null)).toBe("quiet");
    expect(createScenario("no-such-scenario").name).toBe("quiet");
  });

  it("live plays the scripted timeline to a closed incident", async () => {
    const scenario = createScenario("live", { stepMs: 10 });
    const seen: string[] = [];
    scenario.source.subscribeEvents((e) => seen.push(e.type));
    const stop = scenario.start();
    await waitFor(() => expect(seen).toContain("closed"), { timeout: 2000 });
    expect(seen).toEqual(["opened", "light_set", "call_requested", "escalated", "light_set", "call_requested", "acked", "closed"]);
    stop();
  });
});

describe("stub session (12.1)", () => {
  it("names the user demo and Sign out shows the notice, with no token", async () => {
    let signedOut = 0;
    const session = createStubSession({ groups: [], onSignOut: () => void (signedOut += 1) });
    expect(session.getDisplayName()).toBe("demo");
    expect(session.getAccessToken()).toBeNull();
    await session.signOut();
    expect(signedOut).toBe(1);
  });
});
