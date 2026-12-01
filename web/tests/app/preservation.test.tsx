/**
 * Preservation tests (spec control-room-ui-fix, task 6; Property 6). Written on unfixed code; they
 * must pass before and after the fix. Already covered elsewhere and not repeated here:
 * - in-memory tokens, kept data after a failed renewal: tests/auth/session.test.ts (3.2, 3.3)
 * - redirect and logout URIs: tests/auth/session.test.ts (3.1)
 * - config loader and one error screen: tests/config/load.test.ts, tests/app/shell.test.tsx (3.4)
 * - fixture-driven screens, no-network source guard: tests/data/seam.test.ts (3.5, 3.6)
 * - `/light` outside the guard (pure check): tests/app/routes.test.ts (3.7)
 *
 * **Validates: Requirements 3.4, 3.5, 3.7, 3.8, 3.9**
 */
import "../support/jsdom-stubs";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, type AppDeps } from "../../src/app/App";
import { guardDecision } from "../../src/auth/session";
import { parseConfig, type WebConfig } from "../../src/config/load";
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

afterEach(() => vi.unstubAllGlobals());

describe("config first, one error screen (3.4)", () => {
  it("a failed config shows only the error screen: no session, no source, no screen, no network", async () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network used")));
    vi.stubGlobal("fetch", fetchSpy);
    const createSession = vi.fn<NonNullable<AppDeps["createSession"]>>();
    const createDataSource = vi.fn<AppDeps["createDataSource"]>();
    const renderScreen = vi.fn(() => <div data-testid="screen" />);
    for (const reason of ["missing", "not_json", "invalid"] as const) {
      const { unmount } = render(
        <App
          deps={{
            loadConfig: async () => ({ status: "error", reason }),
            createSession,
            createDataSource,
            lightPorts: createFakeLightPorts(),
            renderScreen,
            pathname: "/",
          }}
        />,
      );
      expect(await screen.findByText(labels.configError)).toBeInTheDocument();
      expect(screen.getAllByText(labels.configError)).toHaveLength(1);
      unmount();
    }
    expect(createSession).not.toHaveBeenCalled();
    expect(createDataSource).not.toHaveBeenCalled();
    expect(renderScreen).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("builds no session while config is still loading", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const createSession = vi.fn<NonNullable<AppDeps["createSession"]>>();
    render(
      <App
        deps={{
          loadConfig: async () => {
            await gate;
            return { status: "error", reason: "missing" };
          },
          createSession,
          createDataSource: vi.fn(),
          lightPorts: createFakeLightPorts(),
          pathname: "/",
        }}
      />,
    );
    expect(createSession).not.toHaveBeenCalled();
    release();
    expect(await screen.findByText(labels.configError)).toBeInTheDocument();
  });
});

describe("/light stays outside the guard (3.7)", () => {
  it.each(["/light", "/light/"])("%s renders the light window with no session created", async (pathname) => {
    const createSession = vi.fn<NonNullable<AppDeps["createSession"]>>();
    const createDataSource = vi.fn<AppDeps["createDataSource"]>();
    render(
      <App
        deps={{
          loadConfig: async () => ({ status: "ready", config }),
          createSession,
          createDataSource,
          lightPorts: createFakeLightPorts(),
          renderLightWindow: () => <div data-testid="light-window" />,
          pathname,
        }}
      />,
    );
    expect(await screen.findByTestId("light-window")).toBeInTheDocument();
    expect(createSession).not.toHaveBeenCalled();
    expect(createDataSource).not.toHaveBeenCalled();
  });

  it("guardDecision renders /light in every status; other paths keep today's decisions", () => {
    for (const s of ["loading", "signed_out", "signed_in", "signing_out", "renewal_failed"] as const) {
      expect(guardDecision("/light", s)).toBe("render");
    }
    // Sign-out in progress: guarded paths wait and never start a sign-in.
    expect(guardDecision("/", "signing_out")).toBe("wait");
    expect(guardDecision("/incidents", "signing_out")).toBe("wait");
    expect(guardDecision("/", "loading")).toBe("wait");
    expect(guardDecision("/", "signed_out")).toBe("sign_in");
    expect(guardDecision("/", "signed_in")).toBe("render");
    expect(guardDecision("/", "renewal_failed")).toBe("render");
  });
});

describe("guarded screens get the injected source and no token (3.5)", () => {
  it("builds one Data_Source from the config and renders the injected screen in the shell", async () => {
    const source = createFixtureDataSource();
    const createDataSource = vi.fn<AppDeps["createDataSource"]>(() => source);
    const state = { status: "signed_in" as const, groups: [] as string[] };
    const fakeSession = {
      start: async () => state,
      getState: () => state,
      subscribe: () => () => {},
      getAccessToken: () => null,
      isDemoUser: () => false,
      getDisplayName: () => "Signed in",
      signIn: async () => {},
      signOut: async () => {},
      dispose: () => {},
    };
    render(
      <App
        deps={{
          loadConfig: async () => ({ status: "ready", config }),
          createSession: () => fakeSession,
          createDataSource,
          lightPorts: createFakeLightPorts(),
          renderScreen: () => <div data-testid="screen" />,
          pathname: "/",
        }}
      />,
    );
    expect(await screen.findByTestId("screen")).toBeInTheDocument();
    expect(createDataSource).toHaveBeenCalledTimes(1);
    expect(createDataSource.mock.calls[0]?.[0]).toEqual(config);
  });
});

describe("config.json keys and Data_Source interface unchanged (3.8)", () => {
  it("accepts exactly the eight known keys, requires each, and drops the rest", () => {
    const keys = [
      "apiUrl",
      "cognitoDomain",
      "region",
      "tier1WaitSeconds",
      "tier2WaitSeconds",
      "userPoolClientId",
      "userPoolId",
      "wsUrl",
    ];
    expect(Object.keys(parseConfig({ ...config, extra: 1 }) ?? {}).sort()).toEqual(keys);
    for (const key of keys) expect(parseConfig({ ...config, [key]: undefined })).toBeNull();
  });

  it("the Data_Source offers the eight methods of the seam", () => {
    const source = createFixtureDataSource() as unknown as Record<string, unknown>;
    for (const m of [
      "ack",
      "getConnectionStatus",
      "getContext",
      "getIncident",
      "getReview",
      "listIncidents",
      "subscribeConnection",
      "subscribeEvents",
    ]) {
      expect(typeof source[m], m).toBe("function");
    }
  });
});
