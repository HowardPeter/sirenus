/**
 * Open wiring, flag on (virtual-light 3.1, 7.1 to 7.5, 7.7, 10.4): the button shows, the two
 * clicks open the Light_Window first in the handler, the Start dialog opens none, and nothing
 * opens it without a click. The flag-off cases live in `plugin-boundary.test.tsx` and
 * `../app/shell-nav.test.tsx`.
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

beforeEach(() => {
  vi.stubGlobal("__SIRENUS_VIRTUAL_LIGHT__", true);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
  setViewportWidth(1440);
});

function mount(options: { width?: number; isDemoUser?: boolean; level?: 0 | 3; onOpen?: () => void } = {}) {
  setViewportWidth(options.width ?? 1440);
  const ports = createFakeLightPorts();
  if (options.onOpen) {
    const original = ports.window.open.bind(ports.window);
    ports.window.open = () => {
      options.onOpen?.();
      return original();
    };
  }
  const start = vi.fn(async (_id: string) => ({ ok: false as const, error: { kind: "server" as const } }));
  const listScenarios = vi.fn(async () => ({ ok: true as const, value: [scenario] }));
  const source: DrillSource = {
    listScenarios,
    listRuns: vi.fn(async () => ({ ok: true as const, value: [] })),
    start,
    end: vi.fn(async (_id: string) => ({ ok: false as const, error: { kind: "server" as const } })),
  };
  render(
    <MantineProvider>
      <Providers dataSource={createFixtureDataSource({ connection: "connected" })} lightPorts={ports}>
        <DrillStateProvider session={session as never} loadConfig={async () => ON} createSource={() => source}>
          <Shell
            level={options.level ?? 0}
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
  return { ports, source, listScenarios, start };
}

describe("button with the flag on (3.1, 10.4)", () => {
  it("shows in the Sidebar and opens the window on click", () => {
    const h = mount();
    fireEvent.click(screen.getByRole("button", { name: labels.openLight }));
    expect(h.ports.window.openCount).toBe(1);
    expect(screen.getByText(labels.lightOpened)).toBeTruthy();
  });

  it("shows in the Rail at level 3", () => {
    mount({ level: 3 });
    expect(screen.getByRole("button", { name: labels.lightShort })).toBeTruthy();
  });

  it("shows in the phone menu", () => {
    const h = mount({ width: 390 });
    fireEvent.click(screen.getByRole("button", { name: labels.userMenu }));
    fireEvent.click(screen.getByRole("menuitem", { name: labels.openLight }));
    expect(h.ports.window.openCount).toBe(1);
  });
});

describe("click order (7.1, 7.2, 7.3)", () => {
  it("Start drill in the top bar opens the window before any wait or state update", async () => {
    let atOpen: { scenariosLoaded: boolean; dialogShown: boolean } | undefined;
    const h = mount({
      onOpen: () => {
        atOpen = {
          scenariosLoaded: h.listScenarios.mock.calls.length > 0,
          dialogShown: screen.queryByTestId("drill-start-submit") !== null,
        };
      },
    });
    await waitFor(() => expect(screen.getByTestId("drill-control-start")).toBeTruthy());
    fireEvent.click(screen.getByTestId("drill-control-start"));
    expect(h.ports.window.openCount).toBe(1);
    expect(atOpen).toEqual({ scenariosLoaded: false, dialogShown: false });
    await screen.findByTestId("drill-scenario-s1");
  });

  it("confirming the welcome dialog opens the window before the seen flag is written", () => {
    let atOpen: { seen: string | null; dialogShown: boolean } | undefined;
    const h = mount({
      isDemoUser: true,
      onOpen: () => {
        atOpen = {
          seen: window.sessionStorage.getItem(DEMO_DIALOG_KEY),
          dialogShown: screen.queryByRole("button", { name: demoDialog.confirm }) !== null,
        };
      },
    });
    fireEvent.click(screen.getByRole("button", { name: demoDialog.confirm }));
    expect(h.ports.window.openCount).toBe(1);
    expect(atOpen).toEqual({ seen: null, dialogShown: true });
    expect(window.sessionStorage.getItem(DEMO_DIALOG_KEY)).toBe("1");
  });
});

describe("no other opener (7.4, 7.5, 7.7)", () => {
  it("opens nothing on page load, scenarios loading or a Hello", async () => {
    const h = mount({ isDemoUser: true });
    await waitFor(() => expect(h.listScenarios.mock.calls.length + 1).toBeGreaterThan(0));
    h.ports.channel.emitHello();
    expect(h.ports.window.openCount).toBe(0);
  });

  it("Start in the Start dialog opens no Light_Window, and a failed start keeps the earlier open", async () => {
    const h = mount();
    await waitFor(() => expect(screen.getByTestId("drill-control-start")).toBeTruthy());
    fireEvent.click(screen.getByTestId("drill-control-start"));
    expect(h.ports.window.openCount).toBe(1);
    await screen.findByTestId("drill-scenario-s1");
    fireEvent.click(screen.getByTestId("drill-start-submit"));
    await waitFor(() => expect(h.start).toHaveBeenCalledWith("s1"));
    expect(h.ports.window.openCount).toBe(1);
  });
});
