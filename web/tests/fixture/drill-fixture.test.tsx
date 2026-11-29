/** Drill fixtures (requirements 11.1, 11.2, 11.4): every fixture Run passes the wire mapper; every drill Scenario renders its surface. */
import "../support/jsdom-stubs";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../../src/app/App";
import {
  createFixtureDrillSource,
  fixtureDrillRuns,
  fixtureDrillRunsAt,
  fixtureDrillScenarios,
  wireRuns,
  wireScenarios,
} from "../../src/data/fixture/drill-fixture";
import { createScenario, SCENARIOS, type ScenarioName } from "../../src/data/fixture/scenarios";
import { decodeRun, decodeScenarios } from "../../src/data/live/drill-wire";
import { createFixtureDeps } from "../../src/fixture/fixture-deps";
import { createFakeLightPorts } from "../support/fake-light-ports";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe("fixture data goes through the wire mapper (11.4)", () => {
  for (const key of Object.keys(wireRuns) as (keyof typeof wireRuns)[]) {
    it(`Run ${key} maps`, () => {
      const result = decodeRun(wireRuns[key]);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value).toEqual(fixtureDrillRuns[key]);
    });
  }

  it("shifted Runs map for every Run, with the current phase 45 s old", () => {
    const now = Date.parse("2026-12-01T12:00:00.000Z");
    const shifted = fixtureDrillRunsAt(now);
    for (const key of Object.keys(wireRuns) as (keyof typeof wireRuns)[]) {
      if (key === "doneSafety") continue; // fixed date for "Last drill", never moved
      const run = shifted[key];
      const starts = Object.values(run.phaseStartedAt).map((t) => Date.parse(t as string));
      expect(now - Math.max(...starts)).toBe(45_000);
    }
  });

  it("the scenario list maps and is non-empty", () => {
    expect(decodeScenarios(wireScenarios).ok).toBe(true);
    expect(fixtureDrillScenarios.length).toBeGreaterThan(0);
  });

  it("the ending Run has endRequested; the others do not", () => {
    expect(fixtureDrillRuns.ending.endRequested).toBeDefined();
    expect(fixtureDrillRuns.warming.endRequested).toBeUndefined();
    expect(fixtureDrillRuns.warming.endReason).toBeUndefined();
  });

  it("the fixture source serves its Runs and scenarios", async () => {
    const source = createFixtureDrillSource({ runs: [fixtureDrillRuns.injecting] });
    const runs = await source.listRuns({ limit: 1 });
    expect(runs.ok && runs.value[0]?.phase).toBe("injecting");
    const scenarios = await source.listScenarios();
    expect(scenarios.ok && scenarios.value.length).toBe(fixtureDrillScenarios.length);
  });
});

const STEP_MS = 30;

function renderScenario(name: string) {
  const scenario = createScenario(name, { stepMs: STEP_MS });
  const stop = scenario.start();
  const deps = { ...createFixtureDeps(scenario, () => undefined), lightPorts: createFakeLightPorts(), pathname: "/" };
  render(<App deps={deps} />);
  return stop;
}

/** Test ids each drill Scenario must show once rendered (requirements 11.1, 11.2). */
const EXPECTED: Partial<Record<ScenarioName, readonly string[]>> = {
  "drill-idle": ["drill-control-start"],
  "drill-dialog-real": ["drill-start-dialog", "drill-call-notice", "drill-scenario-detail"],
  "drill-dialog-stub": ["drill-start-dialog", "drill-call-notice", "drill-scenario-detail"],
  "drill-dialog-unknown-call": ["drill-start-dialog", "drill-call-notice", "drill-scenario-detail"],
  "drill-dialog-demo-user": ["drill-start-dialog", "drill-shared-demo"],
  "drill-dialog-settling": ["drill-start-dialog", "drill-settling-note"],
  "drill-dialog-loading": ["drill-start-dialog", "drill-scenarios-loading"],
  "drill-dialog-error": ["drill-start-dialog", "drill-scenarios-error"],
  "drill-start-busy": ["drill-start-dialog", "drill-start-alert"],
  "drill-start-alarm-active": ["drill-start-dialog", "drill-start-alert"],
  "drill-daily-limit": ["drill-start-dialog", "drill-start-alert"],
  "drill-warming": ["running-popover", "phase-rows", "end-fault"],
  "drill-injecting": ["running-popover", "phase-rows", "end-fault"],
  "drill-recovering": ["running-popover", "phase-rows", "phase-note"],
  "drill-ending": ["running-popover", "ending-line"],
  "drill-end-error": ["running-popover", "end-error"],
  "drill-status-stale": ["running-popover", "stale-line"],
  "live-drill": ["drill-control-running"],
};

const DRILL_NAMES = SCENARIOS.filter((n) => n.startsWith("drill-") || n === "live-drill");

describe("every drill Scenario renders its surface (11.1, 11.2)", () => {
  it("covers all drill Scenarios", () => {
    expect(DRILL_NAMES).toHaveLength(19);
    for (const name of DRILL_NAMES) if (name !== "drill-off") expect(EXPECTED[name]).toBeDefined();
  });

  for (const name of DRILL_NAMES) {
    it(name, async () => {
      const stop = renderScenario(name);
      await screen.findByTestId("status-line");
      if (name === "drill-off") {
        expect(screen.queryByTestId("drill-control-start")).toBeNull();
        expect(screen.queryByTestId("drill-control-running")).toBeNull();
        expect(screen.queryByTestId("drill-call-notice")).toBeNull();
        expect(screen.queryByTestId("running-popover")).toBeNull();
      } else {
        for (const id of EXPECTED[name] ?? []) {
          expect(await screen.findByTestId(id, undefined, { timeout: 3000 })).toBeInTheDocument();
        }
      }
      // A closed Mantine Modal can leave its root node; its content only renders while open.
      if (name === "drill-idle") expect(screen.queryByTestId("drill-call-notice")).toBeNull();
      if (name === "drill-ending") expect(screen.queryByTestId("end-fault")).toBeNull();
      if (name === "drill-recovering") {
        expect(screen.queryByTestId("end-fault")).toBeNull();
        expect(screen.getByTestId("phase-row-recovering")).toHaveTextContent("Removing fault");
        expect(screen.getByTestId("phase-note")).toHaveTextContent("Removing the fault. This takes a few seconds.");
      }
      if (name === "drill-dialog-real") {
        await waitFor(() => expect(screen.getByTestId("drill-call-notice")).toHaveTextContent("real on-call phone"));
      }
      stop();
    });
  }
});
