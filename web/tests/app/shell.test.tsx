/** Component tests for the shell (task 11.2). Uses the fixture source and the fake light ports. */
import "../support/jsdom-stubs";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { App, type AppDeps } from "../../src/app/App";
import { Providers } from "../../src/app/Providers";
import { DEMO_DIALOG_KEY, Shell, type ShellProps } from "../../src/app/Shell";
import { createFixtureDataSource, type FixtureDataSource } from "../../src/data/fixture";
import { demoDialog, labels } from "../../src/text/ui-text";
import { createFakeLightPorts, type FakeLightPorts } from "../support/fake-light-ports";

// Each test is a new browser session for the once-per-session dialog.
afterEach(() => window.sessionStorage.clear());

interface Setup {
  source: FixtureDataSource;
  ports: FakeLightPorts;
}

function renderShell(
  props: Partial<ShellProps> = {},
  options: { blocked?: boolean; source?: FixtureDataSource; ports?: FakeLightPorts } = {},
): Setup & { rerender: () => void; container: HTMLElement } {
  const source = options.source ?? createFixtureDataSource();
  const ports = options.ports ?? createFakeLightPorts(options.blocked !== undefined ? { blocked: options.blocked } : {});
  const full: ShellProps = {
    level: 0,
    sessionStatus: "signed_in",
    isDemoUser: false,
    onSignIn: () => undefined,
    ...props,
  };
  const tree = (p: ShellProps): ReactNode => (
    <MantineProvider>
      <Providers dataSource={source} lightPorts={ports}>
        <Shell {...p}>
          <p>screen</p>
        </Shell>
      </Providers>
    </MantineProvider>
  );
  const result = render(tree(full));
  return { source, ports, container: result.container, rerender: () => result.rerender(tree(full)) };
}

describe("demo dialog (12.1, 12.2)", () => {
  it("shows the brief's text and the Got it button (11.3)", () => {
    renderShell({ isDemoUser: true });
    const dialog = screen.getByRole("dialog", { name: "Shared demo" });
    expect(dialog).toHaveTextContent(
      "This is a shared demo account. Other people may be using it right now: incidents, acks and the light are shared by everyone, so the screen can change without you doing anything.",
    );
    expect(screen.getByRole("button", { name: "Got it" })).toBeInTheDocument();
  });

  it("shows once for group demo and not again in the same session", () => {
    const first = renderShell({ isDemoUser: true });
    expect(screen.getByRole("dialog", { name: demoDialog.title })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: demoDialog.confirm }));
    expect(screen.queryByRole("dialog", { name: demoDialog.title })).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem(DEMO_DIALOG_KEY)).toBe("1");

    // A remount in the same session does not show it again.
    first.rerender();
    expect(screen.queryByRole("dialog", { name: demoDialog.title })).not.toBeInTheDocument();
  });

  it("does not show again on a fresh mount after it was confirmed", () => {
    window.sessionStorage.setItem(DEMO_DIALOG_KEY, "1");
    renderShell({ isDemoUser: true });
    expect(screen.queryByRole("dialog", { name: demoDialog.title })).not.toBeInTheDocument();
  });

  it("never shows for a user outside group demo", () => {
    renderShell({ isDemoUser: false });
    expect(screen.queryByRole("dialog", { name: demoDialog.title })).not.toBeInTheDocument();
  });
});

describe("demo badge (12.3)", () => {
  it("shows for group demo only", () => {
    renderShell({ isDemoUser: true });
    expect(screen.getAllByText(labels.demoBadge).length).toBeGreaterThan(0);
  });

  it("is absent for other users", () => {
    renderShell({ isDemoUser: false });
    expect(screen.queryByText(labels.demoBadge)).not.toBeInTheDocument();
  });
});

describe("light window button (20.4, 20.5)", () => {
  it("opens the window through the port and shows the opened notice (3.7)", () => {
    const { ports } = renderShell();
    fireEvent.click(screen.getByRole("button", { name: labels.openLight }));
    expect(ports.window.openCount).toBe(1);
    expect(screen.getByText(labels.lightOpened)).toBeInTheDocument();
    expect(screen.queryByText(labels.popupBlocked)).not.toBeInTheDocument();
  });

  it("shows the notice when the popup is blocked", () => {
    const { ports } = renderShell({}, { blocked: true });
    fireEvent.click(screen.getByRole("button", { name: labels.openLight }));
    expect(ports.window.openCount).toBe(1);
    expect(screen.getByText(labels.popupBlocked)).toBeInTheDocument();
  });

  it("clears the notice when a later open succeeds", () => {
    const { ports } = renderShell({}, { blocked: true });
    const button = screen.getByRole("button", { name: labels.openLight });
    fireEvent.click(button);
    ports.window.blocked = false;
    fireEvent.click(button);
    expect(screen.queryByText(labels.popupBlocked)).not.toBeInTheDocument();
  });
});

describe("level (16.3)", () => {
  it.each([0, 1, 2, 3] as const)("sets data-level=%s on the root", (level) => {
    const { container } = renderShell({ level });
    expect(container.querySelector(".cr-root")).toHaveAttribute("data-level", String(level));
  });

  it("hides side panels at Level 3 through the level variables and keeps them at Level 2", () => {
    const css = readFileSync(resolve(__dirname, "../../src/styles/levels.css"), "utf8");
    const block = (level: number) =>
      new RegExp(`\\[data-level="${level}"\\]\\s*\\{[^}]*\\}`).exec(css)?.[0] ?? "";
    expect(block(3)).toMatch(/--side-panel-display:\s*none/);
    expect(block(2)).toMatch(/--side-panel-display:\s*block/);
    expect(css).toMatch(/\.cr-side-panel\s*\{[^}]*display:\s*var\(--side-panel-display\)/);

    // Level 2: the Sidebar. Level 3: the Rail replaces it (control-room-ux 5.1).
    const two = renderShell({ level: 2 });
    expect(screen.getByTestId("side-panel")).toHaveClass("cr-side-panel");
    expect(two.container.querySelector("[data-testid=rail]")).toBeNull();
    cleanup();

    renderShell({ level: 3 });
    expect(screen.queryByTestId("side-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("rail").closest("[data-level]")).toHaveAttribute("data-level", "3");
    expect(screen.getByText("screen")).toBeInTheDocument();
  });
});

describe("notices (10.5, 1.7)", () => {
  it("shows the offline text once, in the status line only, and the chip follows the socket", () => {
    const { source } = renderShell(
      { statusText: labels.offlineNotice },
      { source: createFixtureDataSource({ connection: "disconnected" }) },
    );
    expect(screen.getAllByText(labels.offlineNotice)).toHaveLength(1);
    expect(screen.getByTestId("link-chip")).toHaveAttribute("data-state", "disconnected");
    act(() => source.setConnection("connected"));
    expect(screen.getByTestId("link-chip")).toHaveAttribute("data-state", "connected");
  });

  it("adds no offline notice of its own while the socket is down", () => {
    renderShell({}, { source: createFixtureDataSource({ connection: "disconnected" }) });
    expect(screen.queryByText(labels.offlineNotice)).not.toBeInTheDocument();
  });

  it("shows the sign-in notice after a failed renewal and signs in on the user's choice", () => {
    const onSignIn = vi.fn();
    renderShell({ sessionStatus: "renewal_failed", onSignIn });
    expect(screen.getByText(labels.signInNeeded)).toBeInTheDocument();
    expect(screen.getByText("screen")).toBeInTheDocument();
    expect(onSignIn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: labels.signIn }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });
});

describe("config error screen (2.2)", () => {
  it("shows one error screen and builds no data source", async () => {
    const createDataSource = vi.fn<AppDeps["createDataSource"]>();
    const createSession = vi.fn<NonNullable<AppDeps["createSession"]>>();
    render(
      <App
        deps={{
          loadConfig: async () => ({ status: "error", reason: "missing" }),
          createSession,
          createDataSource,
          lightPorts: createFakeLightPorts(),
          pathname: "/",
        }}
      />,
    );
    expect(await screen.findByText(labels.configError)).toBeInTheDocument();
    expect(createDataSource).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: labels.openLight })).not.toBeInTheDocument();
  });
});
