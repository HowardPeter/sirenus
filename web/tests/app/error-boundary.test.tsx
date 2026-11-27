/**
 * Screen-throw exploration test (spec control-room-ui-fix, task 4; Property 4).
 * A screen that throws while rendering must show one short notice inside the shell, with the
 * header and nav still on screen. MUST fail on unfixed code: there is no error boundary, so React
 * unmounts the whole root and the page is blank.
 *
 * **Validates: Requirements 1.3, 2.16**
 */
import { render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, type AppDeps } from "../../src/app/App";
import type { Session, SessionState } from "../../src/auth/session";
import type { WebConfig } from "../../src/config/load";
import { createFixtureDataSource } from "../../src/data/fixture";
import { labels } from "../../src/text/ui-text";
import { createFakeLightPorts } from "../support/fake-light-ports";
import "../support/jsdom-stubs";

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

const SIGNED_IN: SessionState = { status: "signed_in", groups: [] };

function signedInSession(): Session {
  return {
    start: async () => SIGNED_IN,
    getState: () => SIGNED_IN,
    subscribe: () => () => {},
    getAccessToken: () => "token",
    isDemoUser: () => false,
    getDisplayName: () => "Signed in",
    signIn: async () => {},
    signOut: async () => {},
    dispose: () => {},
  };
}

function Thrower(): never {
  throw new Error("screen exploded");
}

afterEach(() => vi.restoreAllMocks());

describe("a screen that throws", () => {
  it("shows one notice inside the shell; header and nav remain (1.3, 2.16)", async () => {
    // React logs the caught render error; keep the output quiet.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const deps: AppDeps = {
      loadConfig: async () => ({ status: "ready", config }),
      createSession: () => signedInSession(),
      createDataSource: () => createFixtureDataSource(),
      lightPorts: createFakeLightPorts(),
      renderScreen: () => <Thrower />,
      pathname: "/",
    };
    render(<App deps={deps} />);

    // Shell chrome first: it must be there, and must stay after the throw.
    const main = await screen.findByRole("main", undefined, { timeout: 2000 });
    expect(screen.getByRole("banner")).toBeInTheDocument();
    const nav = screen.getByRole("navigation");
    expect(within(nav).getByRole("link", { name: labels.review })).toBeInTheDocument();

    // 2.16: exactly one notice, inside the screen area.
    expect(within(main).getAllByRole("alert")).toHaveLength(1);
  });
});
