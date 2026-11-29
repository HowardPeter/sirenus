/** In `ended-failed-denied` the incident card and the Incident screen carry no drill text (control-room-drill 8.5, 11.11, 17.7). */
import "../support/jsdom-stubs";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../../src/app/App";
import { wireScenarios } from "../../src/data/fixture/drill-fixture";
import { createScenario } from "../../src/data/fixture/scenarios";
import { createFixtureDeps } from "../../src/fixture/fixture-deps";
import { drillText, labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const INCIDENT_ID = "inc-unrelated-open";

function renderScenario(pathname: string) {
  const scenario = createScenario("ended-failed-denied", { stepMs: 30 });
  const stop = scenario.start();
  const deps = { ...createFixtureDeps(scenario, () => undefined), lightPorts: createFakeLightPorts(), pathname };
  render(<App deps={deps} />);
  return stop;
}

/** Phase names, scenario titles and the texts of the popovers and the dialog; "drill" is matched separately. */
const FORBIDDEN: readonly string[] = [
  ...Object.values(drillText.phaseNames),
  ...wireScenarios.scenarios.map((s) => s.title),
  ...Object.values(drillText.resultTexts),
  ...Object.values(drillText.steps),
  drillText.faultOnNotice.title,
  drillText.faultOnNotice.body,
  drillText.runningTitle,
  drillText.dialogTitle,
  drillText.intro,
  drillText.endFault,
  drillText.endingFault,
];

function expectNoDrillText(root: HTMLElement) {
  const text = root.textContent ?? "";
  expect(text).not.toMatch(/drill/i);
  for (const phrase of FORBIDDEN) expect(text, phrase).not.toContain(phrase);
}

describe("ended-failed-denied shows no drill text outside the drill surfaces (8.5, 11.11, 17.7)", () => {
  it("the incident card has none", async () => {
    const stop = renderScenario("/");
    const card = await screen.findByTestId(`incident-card-${INCIDENT_ID}`);
    expect(card).toHaveTextContent("Orders queue depth above threshold");
    expectNoDrillText(card);
    stop();
  });

  it("the Incident screen has none", async () => {
    const stop = renderScenario(`/incidents/${INCIDENT_ID}`);
    await screen.findByTestId("header-card");
    await screen.findByTestId("context");
    const main = screen.getByLabelText(labels.incident);
    expect(main).toHaveTextContent("Orders queue depth above threshold");
    await waitFor(() => expect(screen.queryByTestId("context-skeleton")).not.toBeInTheDocument());
    expectNoDrillText(main);
    stop();
  });
});
