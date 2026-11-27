/**
 * Failed-callback exploration test (spec control-room-ui-fix, task 2, case 3a; Property 2).
 * Lives apart from tests/auth/session.test.ts because it renders `App`. MUST fail on unfixed code,
 * where the guard starts a new sign-in by itself and nothing is shown.
 *
 * **Validates: Requirements 1.8, 2.7, 2.18, 3.7**
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { User, UserManager } from "oidc-client-ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, type AppDeps } from "../../src/app/App";
import { createSession } from "../../src/auth/session";
import type { WebConfig } from "../../src/config/load";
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

function setup(kind: "no-state" | "exchange-error" | "no-code" | "pending") {
  const signinRedirect = vi.fn(async () => {});
  const um = {
    events: { addUserLoaded: vi.fn(), addSilentRenewError: vi.fn(), addUserSignedOut: vi.fn() },
    getUser: vi.fn(async () => null),
    removeUser: vi.fn(async () => {}),
    startSilentRenew: vi.fn(),
    stopSilentRenew: vi.fn(),
    signinRedirect,
    signinCallback: vi.fn(() =>
      kind === "no-state"
        ? Promise.reject(new Error("No matching state found in storage"))
        : kind === "exchange-error"
          ? Promise.reject(new Error("invalid_grant"))
          : new Promise<User>(() => {}),
    ),
  } as unknown as UserManager;
  const search = kind === "no-code" ? "?state=xyz" : "?code=abc&state=xyz";
  const location = {
    origin: "https://app.example.test",
    pathname: "/callback",
    search,
    href: `https://app.example.test/callback${search}`,
  };
  const createDataSource = vi.fn(() => {
    throw new Error("no Data_Source may be created for the sign-in-required screen");
  });
  const deps: AppDeps = {
    loadConfig: async () => ({ status: "ready", config }),
    createSession: (c) => createSession(c, { location, replaceUrl: () => {}, userManager: um }),
    createDataSource: createDataSource as unknown as AppDeps["createDataSource"],
    lightPorts: createFakeLightPorts(),
    renderScreen: () => <div data-testid="screen" />,
    pathname: "/callback",
  };
  return { deps, signinRedirect, createDataSource };
}

afterEach(() => vi.restoreAllMocks());

describe.each(["no-state", "exchange-error", "no-code"] as const)("failed callback: %s", (kind) => {
  it("starts no sign-in by itself and shows the standalone screen; one click starts one sign-in", async () => {
    const { deps, signinRedirect, createDataSource } = setup(kind);
    const { container } = render(<App deps={deps} />);

    // 2.18: the screen with its button, not a blank page.
    const button = await screen.findByRole("button", { name: labels.signIn }, { timeout: 2000 });
    expect(container.textContent?.trim().length ?? 0).toBeGreaterThan(labels.signIn.length);

    // 1.8 / 2.7: no automatic redirect; no shell, no screen, no Data_Source.
    await new Promise((r) => setTimeout(r, 50));
    expect(signinRedirect).not.toHaveBeenCalled();
    expect(screen.queryByRole("banner")).not.toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.queryByTestId("screen")).not.toBeInTheDocument();
    expect(createDataSource).not.toHaveBeenCalled();

    // 2.18: only the user's click starts a sign-in, exactly one.
    fireEvent.click(button);
    await waitFor(() => expect(signinRedirect).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(signinRedirect).toHaveBeenCalledTimes(1);
  });
});

describe("pending callback", () => {
  it("starts no sign-in while the status is loading and shows no screen", async () => {
    const { deps, signinRedirect, createDataSource } = setup("pending");
    render(<App deps={deps} />);
    await new Promise((r) => setTimeout(r, 100));
    expect(signinRedirect).not.toHaveBeenCalled();
    expect(createDataSource).not.toHaveBeenCalled();
    expect(screen.queryByTestId("screen")).not.toBeInTheDocument();
  });
});
