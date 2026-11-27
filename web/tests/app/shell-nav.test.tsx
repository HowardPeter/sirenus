/**
 * Shell navigation tests (control-room-ux task 6; requirements 1.1 to 1.7, 5.1, 5.2; P1, P9).
 * Width comes from a `matchMedia` stub; the Level comes from the `level` prop.
 */
import "../support/jsdom-stubs";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MantineProvider } from "@mantine/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Providers } from "../../src/app/Providers";
import { DEMO_DIALOG_KEY, Shell, type ShellProps } from "../../src/app/Shell";
import { createFixtureDataSource } from "../../src/data/fixture";
import type { ConnectionStatus } from "../../src/data/data-source";
import { fillTemplate, labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";
import { setViewportWidth } from "../support/viewport";

afterEach(() => {
  window.sessionStorage.clear();
  setViewportWidth(1440);
});

interface Options {
  width?: number;
  connection?: ConnectionStatus;
  available?: boolean;
  blocked?: boolean;
}

function renderAt(props: Partial<ShellProps> = {}, options: Options = {}) {
  setViewportWidth(options.width ?? 1440);
  const source = createFixtureDataSource({ connection: options.connection ?? "connected" });
  const ports = createFakeLightPorts({
    available: options.available ?? true,
    ...(options.blocked !== undefined ? { blocked: options.blocked } : {}),
  });
  const full: ShellProps = {
    level: 0,
    sessionStatus: "signed_in",
    isDemoUser: false,
    onSignIn: () => undefined,
    displayName: "Ada Lovelace",
    statusText: "All quiet. No open incidents.",
    ...props,
  };
  render(
    <MantineProvider>
      <Providers dataSource={source} lightPorts={ports}>
        <Shell {...full}>
          <p>screen</p>
        </Shell>
      </Providers>
    </MantineProvider>,
  );
  return { ports };
}

const LEVELS = [0, 1, 2, 3] as const;
const WIDTHS = [1440, 768, 767, 390] as const;

describe("P1: navigation at every Level and width (1.1, 5.1, 5.2)", () => {
  for (const level of LEVELS) {
    for (const width of WIDTHS) {
      it(`level ${level}, ${width} px shows Overview, Incident and Review links`, () => {
        renderAt({ level }, { width });
        const nav = screen.getByRole("navigation");
        for (const key of ["overview", "incident", "review"]) {
          expect(within(nav).getByTestId(`nav-${key}`)).toHaveAttribute("href");
        }
        const phone = width < 768;
        expect(document.querySelector("[data-shell]")).toHaveAttribute(
          "data-shell",
          phone ? "phone" : level === 3 ? "rail" : "sidebar",
        );
      });
    }
  }
});

describe("page title (5.2)", () => {
  it("sits under the status row below 768 px", () => {
    renderAt({}, { width: 390 });
    const row = screen.getByTestId("status-row");
    const title = screen.getByTestId("page-title");
    expect(title).toHaveTextContent(labels.overview);
    expect(row.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("sits above the screen at 768 px and wider, once", () => {
    renderAt({}, { width: 768 });
    expect(screen.getAllByTestId("page-title")).toHaveLength(1);
    expect(screen.getByTestId("page-title")).toHaveTextContent(labels.overview);
  });
});

describe("Incident badge (1.1)", () => {
  it.each([1440, 390])("shows the open count at %s px", (width) => {
    renderAt({ openCount: 2 }, { width });
    expect(screen.getByTestId("incident-badge")).toHaveTextContent("2");
  });

  it("shows the count in the Rail", () => {
    renderAt({ openCount: 3, level: 3 });
    expect(within(screen.getByTestId("rail")).getByTestId("incident-badge")).toHaveTextContent("3");
  });

  it("shows no badge when nothing is open", () => {
    renderAt({ openCount: 0 });
    expect(screen.queryByTestId("incident-badge")).not.toBeInTheDocument();
  });
});

describe("link chip (1.4)", () => {
  const cases: readonly [ConnectionStatus, string][] = [
    ["connected", labels.linkLive],
    ["connecting", labels.linkConnecting],
    ["disconnected", labels.linkOffline],
  ];
  it.each(cases)("shows the text for %s", (connection, text) => {
    renderAt({}, { connection });
    const chip = screen.getByTestId("link-chip");
    expect(chip).toHaveTextContent(text);
    expect(chip).toHaveAttribute("data-state", connection);
  });
});

describe("Sidebar (1.1, 1.2)", () => {
  it("shows the System block, the name and Shared demo for a Demo_User", () => {
    window.sessionStorage.setItem(DEMO_DIALOG_KEY, "1");
    renderAt({ isDemoUser: true, tierWaitSeconds: { 1: 90, 2: 60 }, region: "us-east-1" });
    const system = screen.getByTestId("system-block");
    expect(system).toHaveTextContent("01:30");
    expect(system).toHaveTextContent("01:00");
    expect(system).toHaveTextContent("us-east-1");
    expect(screen.getByTestId("user-name")).toHaveTextContent("Ada Lovelace");
    expect(within(screen.getByTestId("side-panel")).getByText(labels.demoBadge)).toBeInTheDocument();
  });

  it("opens the menu with the name and Sign out, and calls signOut (1.2, 1.3)", () => {
    const onSignOut = vi.fn();
    renderAt({ onSignOut });
    fireEvent.click(screen.getByTestId("user-menu"));
    expect(screen.getByText(fillTemplate(labels.signedInAs, { name: "Ada Lovelace" }))).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: labels.signOut }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
});

describe("Rail at Level 3 (5.1)", () => {
  it("hides the System block and the name, keeps Light and the avatar", () => {
    renderAt({ level: 3, tierWaitSeconds: { 1: 90, 2: 60 }, region: "us-east-1" });
    const rail = screen.getByTestId("rail");
    expect(screen.queryByTestId("system-block")).not.toBeInTheDocument();
    expect(screen.queryByTestId("user-name")).not.toBeInTheDocument();
    expect(within(rail).queryByText("Ada Lovelace")).not.toBeInTheDocument();
    expect(within(rail).getByRole("button", { name: labels.lightShort })).toBeEnabled();
    expect(within(rail).getByRole("button", { name: labels.userMenu })).toBeInTheDocument();
  });

  it("calls signOut from the avatar menu", () => {
    const onSignOut = vi.fn();
    renderAt({ level: 3, onSignOut });
    fireEvent.click(screen.getByRole("button", { name: labels.userMenu }));
    fireEvent.click(screen.getByRole("menuitem", { name: labels.signOut }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });
});

describe("phone menu (5.2)", () => {
  it("holds the name, Shared demo, Open virtual light and Sign out", () => {
    window.sessionStorage.setItem(DEMO_DIALOG_KEY, "1");
    const onSignOut = vi.fn();
    const { ports } = renderAt({ isDemoUser: true, onSignOut }, { width: 390 });
    expect(screen.queryByText(labels.demoBadge)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: labels.userMenu }));
    expect(screen.getByText(fillTemplate(labels.signedInAs, { name: "Ada Lovelace" }))).toBeInTheDocument();
    expect(screen.getByText(labels.demoBadge)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("menuitem", { name: labels.openLight }));
    expect(ports.window.openCount).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: labels.userMenu }));
    fireEvent.click(screen.getByRole("menuitem", { name: labels.signOut }));
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it("shows no Shared demo badge for other users", () => {
    renderAt({ isDemoUser: false }, { width: 390 });
    fireEvent.click(screen.getByRole("button", { name: labels.userMenu }));
    expect(screen.queryByText(labels.demoBadge)).not.toBeInTheDocument();
  });
});

describe("light button (1.5 to 1.7; P9)", () => {
  it("is disabled with the hint while the port is unavailable", () => {
    renderAt({}, { available: false });
    expect(screen.getByRole("button", { name: labels.openLight })).toBeDisabled();
    expect(screen.getByText(labels.lightUnavailable)).toBeInTheDocument();
  });

  it("is disabled in the Rail with the hint available to assistive tech", () => {
    renderAt({ level: 3 }, { available: false });
    const button = screen.getByRole("button", { name: labels.lightShort });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(labels.lightUnavailable);
  });

  it("is disabled in the phone menu while unavailable", () => {
    const { ports } = renderAt({}, { width: 390, available: false });
    fireEvent.click(screen.getByRole("button", { name: labels.userMenu }));
    expect(screen.getByRole("menuitem", { name: labels.openLight })).toHaveAttribute("data-disabled");
    expect(screen.getByText(labels.lightUnavailable)).toBeInTheDocument();
    expect(ports.window.openCount).toBe(0);
  });

  it("opens the window and shows the blocked notice when the popup is blocked", () => {
    const { ports } = renderAt({}, { blocked: true });
    fireEvent.click(screen.getByRole("button", { name: labels.openLight }));
    expect(ports.window.openCount).toBe(1);
    expect(screen.getByText(labels.popupBlocked)).toBeInTheDocument();
  });
});

describe("Top_Bar status slot (2.1)", () => {
  it("renders the status text and the update time it is given", () => {
    renderAt({ statusText: "Called Sam (primary) at 10:00:00.", updatedAt: Date.UTC(2026, 10, 20, 10, 0, 0) });
    expect(screen.getByTestId("status-line")).toHaveTextContent("Called Sam (primary) at 10:00:00.");
    expect(screen.getByTestId("updated-at")).toHaveTextContent("Updated");
  });
});
