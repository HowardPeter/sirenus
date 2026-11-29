/**
 * Feature: control-room-drill, Property 11
 * Start failure code maps to its dialog alert text, any other failure to the generic text.
 * Unauthorized shows no alert: the session notice says why (design "Wire layer", 5.8).
 * Rendered once with a stubbed DrillSource; each run reopens the dialog so no old alert is left.
 */
import "../support/jsdom-stubs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { createElement } from "react";
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StartDialog } from "../../src/app/StartDialog";
import { DrillStateProvider } from "../../src/app/drill-state";
import { DataSourceProvider, type DataSource } from "../../src/data/data-source";
import type { DrillErrorKind, DrillScenario, DrillSource } from "../../src/data/drill-source";
import type { DrillConfigState } from "../../src/data/live/drill-config";
import { drillText } from "../../src/text/ui-text";

const scenario: DrillScenario = {
  id: "s1",
  order: 1,
  title: "The slow morning",
  postmortem: { company: "Example Co", date: "2020-01-01", url: "https://example.test/postmortem" },
  breaks: "Checkout slows down",
  story: "A short story.",
  maxDurationSeconds: 900,
};

const ON: DrillConfigState = { status: "on", drillApiUrl: "https://drill.example.test", callMode: "stub" };
const session = { getAccessToken: async () => "t", renew: async () => true };

const REFUSALS = ["busy", "alarm_active", "daily_limit"] as const;
const ALERTING: readonly DrillErrorKind[] = [...REFUSALS, "unknown_scenario", "not_found", "server"];

function setup() {
  let failure: DrillErrorKind = "server";
  const start = vi.fn(async (_id: string) => ({ ok: false as const, error: { kind: failure } }));
  const source: DrillSource = {
    listScenarios: async () => ({ ok: true as const, value: [scenario] }),
    listRuns: async () => ({ ok: true as const, value: [] }),
    start,
    end: vi.fn(),
  };
  const data = { subscribeEvents: () => () => {} } as unknown as DataSource;
  const tree = (opened: boolean) =>
    createElement(
      MantineProvider,
      null,
      createElement(
        DataSourceProvider,
        { source: data },
        createElement(
          DrillStateProvider,
          { session: session as never, loadConfig: async () => ON, createSource: () => source },
          createElement(StartDialog, { opened, onClose: () => {} }),
        ),
      ),
    );
  const view = render(tree(false));
  return {
    start,
    setFailure: (k: DrillErrorKind) => {
      failure = k;
    },
    open: async () => {
      view.rerender(tree(true));
      await waitFor(() => expect(screen.getByTestId("drill-scenario-s1")).toBeTruthy());
    },
    close: () => view.rerender(tree(false)),
  };
}

/** Clicks Start and waits until the failed attempt is finished (button enabled again). */
async function attemptStart(start: { mock: { calls: unknown[] } }) {
  const before = start.mock.calls.length;
  fireEvent.click(screen.getByTestId("drill-start-submit"));
  await waitFor(() => {
    expect(start.mock.calls.length).toBe(before + 1);
    expect((screen.getByTestId("drill-start-submit") as HTMLButtonElement).disabled).toBe(false);
  });
}

afterEach(cleanup);

describe("StartDialog start failure texts", () => {
  it("Feature: control-room-drill, Property 11: a refusal code shows its text, any other failure the generic text (5.4, 5.5, 5.6, 5.7)", async () => {
    const h = setup();
    // Let discovery finish so the source exists before the dialog opens and loads the scenarios.
    await new Promise((r) => setTimeout(r, 0));
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...ALERTING), async (kind) => {
        h.setFailure(kind);
        await h.open();
        expect(screen.queryByTestId("drill-start-alert")).toBeNull();
        await attemptStart(h.start);
        const expected = (REFUSALS as readonly string[]).includes(kind)
          ? drillText.startRefusals[kind as (typeof REFUSALS)[number]]
          : drillText.startFailed;
        expect(screen.getByTestId("drill-start-alert").textContent).toBe(expected);
        h.close();
      }),
      { numRuns: 100 },
    );
  }, 60_000);

  it("unauthorized shows no alert and re-enables the button (documented exception)", async () => {
    const h = setup();
    await new Promise((r) => setTimeout(r, 0));
    h.setFailure("unauthorized");
    await h.open();
    await attemptStart(h.start);
    expect(screen.queryByTestId("drill-start-alert")).toBeNull();
  });
});
