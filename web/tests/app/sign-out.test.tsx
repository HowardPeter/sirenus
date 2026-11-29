/**
 * Sign-out regression: clicking "Sign out" must leave for the hosted logout and must not start a
 * new sign-in from the guard (the guard waits while the status is `signing_out`).
 * Renders the real App with the real session over a fake UserManager.
 */
import "../support/jsdom-stubs";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { User, UserManager } from "oidc-client-ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, type AppDeps } from "../../src/app/App";
import { createSession } from "../../src/auth/session";
import type { WebConfig } from "../../src/config/load";
import { createFixtureDataSource } from "../../src/data/fixture";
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

const signedInUser = { access_token: "token", expired: false, state: undefined } as unknown as User;

afterEach(() => window.history.replaceState(null, "", "/"));

describe("Sign out from a guarded screen", () => {
  it("navigates to the hosted logout once and never starts a sign-in", async () => {
    const signinRedirect = vi.fn(async () => {});
    const um = {
      events: { addUserLoaded: vi.fn(), addSilentRenewError: vi.fn(), addUserSignedOut: vi.fn() },
      getUser: vi.fn(async () => signedInUser),
      removeUser: vi.fn(async () => {}),
      startSilentRenew: vi.fn(),
      stopSilentRenew: vi.fn(),
      signinRedirect,
      signinSilent: vi.fn(),
      signinCallback: vi.fn(),
    } as unknown as UserManager;
    const navigate = vi.fn();
    const location = {
      origin: "http://localhost:5173",
      pathname: "/incidents",
      search: "",
      href: "http://localhost:5173/incidents",
    };
    window.history.replaceState(null, "", "/incidents");
    const deps: AppDeps = {
      loadConfig: async () => ({ status: "ready", config }),
      createSession: (c) => createSession(c, { location, userManager: um, navigate }),
      createDataSource: () => createFixtureDataSource({ incidents: [], timelines: {} }),
      lightPorts: createFakeLightPorts(),
      renderScreen: () => <div data-testid="screen" />,
      pathname: "/incidents",
    };
    render(<App deps={deps} />);

    fireEvent.click(await screen.findByTestId("user-menu"));
    fireEvent.click(screen.getByRole("menuitem", { name: labels.signOut }));

    await waitFor(() => expect(navigate).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 50));

    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin + url.pathname).toBe("https://auth.example.test/logout");
    expect(url.searchParams.get("logout_uri")).toBe("http://localhost:5173/");
    expect(signinRedirect).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("screen")).not.toBeInTheDocument();
  });
});
