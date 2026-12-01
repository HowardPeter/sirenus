/** Drill state Scenarios (requirements 11.4, 11.6 to 11.14): every state Run passes the wire mapper; every Scenario renders. */
import "../support/jsdom-stubs";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../../src/app/App";
import {
  fixtureStateIncidents,
  fixtureStateRuns,
  FIXTURE_DRILL_NOW,
  wireStateRuns,
  type DrillStateName,
} from "../../src/data/fixture/drill-fixture";
import { createScenario } from "../../src/data/fixture/scenarios";
import { decodeRun } from "../../src/data/live/drill-wire";
import { createFixtureDeps } from "../../src/fixture/fixture-deps";
import { labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const STATES: readonly DrillStateName[] = [
  "starting",
  "fault-waiting",
  "fault-unacked",
  "fault-acked",
  "ended-failed-denied",
  "ended-ok",
  "ended-old",
  "done-ended-settling",
  "done-max-duration-settling",
];

const SEC = 1000;
const MIN = 60 * SEC;

function renderScenario(name: string, pathname = "/") {
  const scenario = createScenario(name, { stepMs: 30 });
  const stop = scenario.start();
  const deps = { ...createFixtureDeps(scenario, () => undefined), lightPorts: createFakeLightPorts(), pathname };
  render(<App deps={deps} />);
  return stop;
}

describe("state Runs go through the wire mapper (11.4)", () => {
  const wire = wireStateRuns();
  const runs = fixtureStateRuns();

  for (const name of STATES) {
    it(`Run ${name} maps`, () => {
      const result = decodeRun(wire[name]);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.value).toEqual(runs[name]);
    });
  }

  it("phases and ages match 11.6 to 11.13", () => {
    const age = (iso: string | undefined) => FIXTURE_DRILL_NOW - Date.parse(iso as string);
    expect(runs.starting.phase).toBe("warming");
    expect(age(runs.starting.phaseStartedAt.warming)).toBe(2 * SEC);
    expect(runs["fault-waiting"].phase).toBe("injecting");
    expect(runs["fault-unacked"].phase).toBe("injecting");
    expect(runs["fault-acked"].phase).toBe("injecting");
    const denied = runs["ended-failed-denied"];
    expect([denied.phase, denied.endReason, denied.failure]).toEqual(["done", "failed", "fault_start_denied"]);
    expect(age(denied.phaseStartedAt.done)).toBe(MIN);
    const ok = runs["ended-ok"];
    expect([ok.phase, ok.endReason]).toEqual(["done", "ended"]);
    expect(age(ok.phaseStartedAt.done)).toBe(3 * MIN);
    const old = runs["ended-old"];
    expect([old.phase, old.endReason]).toEqual(["done", "failed"]);
    expect(age(old.phaseStartedAt.done)).toBe(11 * MIN);
  });

  it("incidents: none for fault-waiting, unacked and acked by phone, unrelated one for the denied Run (11.7 to 11.10)", () => {
    const found = fixtureStateIncidents();
    expect(found["fault-waiting"]).toBeUndefined();
    expect(found["fault-unacked"]?.timeline.some((e) => e.type === "acked")).toBe(false);
    const acked = found["fault-acked"]?.timeline.find((e) => e.type === "acked");
    expect(acked).toMatchObject({ channel: "phone" });
    expect(found["ended-failed-denied"]?.summary.status).toBe("open");
  });
});

describe("every state Scenario renders (11.6 to 11.13)", () => {
  it("starting: the running chip, nothing open", async () => {
    const stop = renderScenario("starting");
    expect(await screen.findByTestId("drill-control-running", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId("running-popover")).toBeNull();
    stop();
  });

  it("fault-waiting: the running chip and the notice open on load, no incident", async () => {
    const stop = renderScenario("fault-waiting");
    expect(await screen.findByTestId("drill-control-running", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(await screen.findByTestId("drill-notice", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId("incident-card-inc-drill-unacked")).toBeNull();
    stop();
  });

  it("fault-unacked: the running chip and one open incident", async () => {
    const stop = renderScenario("fault-unacked");
    expect(await screen.findByTestId("drill-control-running", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(await screen.findByTestId("incident-card-inc-drill-unacked")).toBeInTheDocument();
    stop();
  });

  it("fault-acked: the filled chip and the running popover open on load", async () => {
    const stop = renderScenario("fault-acked");
    expect(await screen.findByTestId("running-popover", undefined, { timeout: 3000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("drill-control-running")).toHaveAttribute("data-filled", "true"));
    expect(await screen.findByTestId("incident-card-inc-drill-acked")).toBeInTheDocument();
    stop();
  });

  it("ended-failed-denied: the result popover open on load, unrelated incident, no drill text in the card", async () => {
    const stop = renderScenario("ended-failed-denied");
    expect(await screen.findByTestId("result-popover", undefined, { timeout: 3000 })).toBeInTheDocument();
    const card = await screen.findByTestId("incident-card-inc-unrelated-open");
    expect(card.textContent ?? "").not.toMatch(/drill/i);
    stop();
  });

  it("ended-failed-denied: the Incident screen has no drill text (11.11)", async () => {
    const stop = renderScenario("ended-failed-denied", "/incidents/inc-unrelated-open");
    const main = await screen.findByLabelText(labels.incident);
    await within(main).findByTestId("incident-summary");
    expect(main.textContent ?? "").not.toMatch(/drill/i);
    stop();
  });

  it("ended-ok: the result chip only", async () => {
    const stop = renderScenario("ended-ok");
    expect(await screen.findByTestId("drill-control-result", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId("drill-control-start")).toBeNull();
    expect(screen.queryByTestId("result-popover")).toBeNull();
    stop();
  });

  it("ended-old: Start drill, no result chip", async () => {
    const stop = renderScenario("ended-old");
    expect(await screen.findByTestId("drill-control-start", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId("drill-control-result")).toBeNull();
    stop();
  });
});

describe("settling states (brief m8-drill-fix-2, 3.3, 3.4)", () => {
  it("the Runs are done, settling and 10 s old; ended-ok is settled", () => {
    const runs = fixtureStateRuns();
    for (const name of ["done-ended-settling", "done-max-duration-settling"] as const) {
      expect([runs[name].phase, runs[name].settling]).toEqual(["done", true]);
      expect(FIXTURE_DRILL_NOW - Date.parse(runs[name].phaseStartedAt.done as string)).toBe(10 * SEC);
    }
    expect(runs["done-ended-settling"].endReason).toBe("ended");
    expect(runs["done-max-duration-settling"].endReason).toBe("max_duration");
    expect(runs["ended-ok"].settling).toBe(false);
  });

  it.each(["done-ended-settling", "done-max-duration-settling"])("%s: result popover with Start drill off and the note", async (name) => {
    const stop = renderScenario(name);
    const popover = await screen.findByTestId("result-popover", undefined, { timeout: 3000 });
    expect(within(popover).getByTestId("result-start-drill")).toBeDisabled();
    const note = within(popover).getByTestId("result-settling-note");
    expect(note.textContent).toMatch(/^The last drill is settling: .* Next drill from \d{2}:\d{2}:\d{2}\.$/);
    stop();
  });

  it("the Start dialog shows the note and a disabled Start drill; the time is HH:MM:SS", async () => {
    const stop = renderScenario("drill-dialog-settling");
    const note = await screen.findByTestId("drill-settling-note", undefined, { timeout: 3000 });
    // The scenario runs on the real clock: done was 10 s ago, so the next drill is ~230 s away.
    expect(note.textContent).toMatch(/Next drill from \d{2}:\d{2}:\d{2}\.$/);
    await waitFor(() => expect(screen.getByTestId("drill-start-submit")).toBeDisabled());
    stop();
  });

  it("a settled run leaves Start drill enabled and shows no note", async () => {
    const stop = renderScenario("drill-dialog-real");
    await screen.findByTestId("drill-scenario-detail", undefined, { timeout: 3000 });
    await waitFor(() => expect(screen.getByTestId("drill-start-submit")).toBeEnabled());
    expect(screen.queryByTestId("drill-settling-note")).toBeNull();
    stop();
  });
});

describe("incident-long-context (11.14)", () => {
  it("renders 57 log lines, 25 CloudTrail rows and the long reason", async () => {
    const stop = renderScenario("incident-long-context", "/incidents/inc-open-1");
    // The screen caps the log block until "Show all" is pressed; the button names the full count.
    const showAll = await screen.findByRole("button", { name: /57/ }, { timeout: 3000 });
    fireEvent.click(showAll);
    await waitFor(() => expect(screen.getAllByTestId("log-line")).toHaveLength(57));
    expect(screen.getAllByTestId("trail-row")).toHaveLength(25);
    const details = await screen.findByLabelText(labels.details);
    expect(details.textContent ?? "").toContain("composite alarm moved to ALARM");
    stop();
  });
});
