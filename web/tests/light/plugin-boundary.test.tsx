/**
 * Plugin boundary, flag off (virtual-light 10.4, 10.5, 10.8): without the Light_Window page the
 * Web_App shows no light button, opens no window, makes no request for it and raises no error.
 * The flag is stubbed through its single compile-time read.
 */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DrillStateProvider } from "../../src/app/drill-state";
import { Providers } from "../../src/app/Providers";
import { DEMO_DIALOG_KEY, Shell } from "../../src/app/Shell";
import { createFixtureDataSource } from "../../src/data/fixture";
import type { DrillScenario, DrillSource } from "../../src/data/drill-source";
import type { DrillConfigState } from "../../src/data/live/drill-config";
import { demoDialog, labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";
import { setViewportWidth } from "../support/viewport";

const ON: DrillConfigState = { status: "on", drillApiUrl: "https://drill.example.test", callMode: "stub" };
const session = { getAccessToken: async () => "t", renew: async () => true };
const scenario: DrillScenario = {
  id: "s1",
  order: 1,
  title: "The slow morning",
  postmortem: { company: "Example Co", date: "2020-01-01", url: "https://example.test/postmortem" },
  breaks: "Checkout slows down",
  story: "A short story.",
  maxDurationSeconds: 900,
};

let fetchSpy: ReturnType<typeof vi.fn>;
let openSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal("__SIRENUS_VIRTUAL_LIGHT__", false);
  fetchSpy = vi.fn();
  openSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("open", openSpy);
  window.open = openSpy as unknown as typeof window.open;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  setViewportWidth(1440);
});

function mount(options: { width?: number; isDemoUser?: boolean } = {}) {
  setViewportWidth(options.width ?? 1440);
  const ports = createFakeLightPorts();
  const start = vi.fn(async (_id: string) => ({ ok: false as const, error: { kind: "server" as const } }));
  const source: DrillSource = {
    listScenarios: async () => ({ ok: true as const, value: [scenario] }),
    listRuns: vi.fn(async () => ({ ok: true as const, value: [] })),
    start,
    end: vi.fn(async (_id: string) => ({ ok: false as const, error: { kind: "server" as const } })),
  };
  const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
  render(
    <MantineProvider>
      <Providers dataSource={createFixtureDataSource({ connection: "connected" })} lightPorts={ports}>
        <DrillStateProvider session={session as never} loadConfig={async () => ON} createSource={() => source}>
          <Shell
            level={0}
            sessionStatus="signed_in"
            isDemoUser={options.isDemoUser ?? false}
            onSignIn={() => undefined}
            displayName="Ada Lovelace"
            statusText="All quiet."
          >
            <p>screen</p>
          </Shell>
        </DrillStateProvider>
      </Providers>
    </MantineProvider>,
  );
  return { ports, source, errors };
}

describe("flag off (10.4, 10.5, 10.8)", () => {
  it.each([1440, 390])("shows no Open virtual light button at %s px", (width) => {
    mount({ width });
    if (width < 768) fireEvent.click(screen.getByRole("button", { name: labels.userMenu }));
    expect(screen.queryByText(labels.openLight)).toBeNull();
    expect(screen.queryByRole("button", { name: labels.openLight })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: labels.openLight })).toBeNull();
  });

  it("shows no light button in the Rail at Level 3 either", () => {
    setViewportWidth(1440);
    const ports = createFakeLightPorts();
    render(
      <MantineProvider>
        <Providers dataSource={createFixtureDataSource({ connection: "connected" })} lightPorts={ports}>
          <Shell level={3} sessionStatus="signed_in" isDemoUser={false} onSignIn={() => undefined}>
            <p>screen</p>
          </Shell>
        </Providers>
      </MantineProvider>,
    );
    expect(screen.queryByRole("button", { name: labels.lightShort })).toBeNull();
  });

  it("Start drill still opens the dialog and a start opens no Light_Window", async () => {
    const h = mount();
    await waitFor(() => expect(h.source.listRuns).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("drill-control-start"));
    await screen.findByTestId("drill-scenario-s1");
    expect(screen.getByTestId("drill-start-submit")).toBeTruthy();
    fireEvent.click(screen.getByTestId("drill-start-submit"));
    await waitFor(() => expect(h.source.start).toHaveBeenCalledWith("s1"));
    expect(h.ports.window.openCount).toBe(0);
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("confirming the demo dialog opens no Light_Window and shows no notice", () => {
    const h = mount({ isDemoUser: true });
    expect(window.sessionStorage.getItem(DEMO_DIALOG_KEY)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: demoDialog.confirm }));
    expect(window.sessionStorage.getItem(DEMO_DIALOG_KEY)).toBe("1");
    expect(h.ports.window.openCount).toBe(0);
    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByText(labels.lightOpened)).toBeNull();
    expect(screen.queryByText(labels.popupBlocked)).toBeNull();
  });

  it("makes no fetch for the Light_Window and logs no error", async () => {
    const h = mount({ isDemoUser: true });
    fireEvent.click(screen.getByRole("button", { name: demoDialog.confirm }));
    await waitFor(() => expect(h.source.listRuns).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("drill-control-start"));
    await screen.findByTestId("drill-scenario-s1");
    const lightCalls = fetchSpy.mock.calls.filter(([url]) => /virtual|light/i.test(String(url)));
    expect(lightCalls).toEqual([]);
    expect(h.errors).not.toHaveBeenCalled();
  });
});
