/**
 * Property 5 (spec control-room-ui-fix, task 7.10): any pair of tier waits in `config.json`
 * reaches Overview as `{1, 2}` unchanged. Lightweight path: the real `App` with the production
 * route renderer and light ports, a stubbed signed-in session and the fixture data source.
 *
 * **Validates: Requirements 2.17**
 */
import { cleanup, render, waitFor } from "@testing-library/react";
import fc from "fast-check";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App, type AppDeps } from "../../src/app/App";
import { productionDeps } from "../../src/app/production-deps";
import type { Session, SessionState } from "../../src/auth/session";
import type { WebConfig } from "../../src/config/load";
import { createFixtureDataSource } from "../../src/data/fixture";

const hoisted = vi.hoisted(() => ({ tierWaits: [] as unknown[] }));

vi.mock("../../src/screens/overview/Overview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/screens/overview/Overview")>();
  const { createElement } = await import("react");
  return {
    ...actual,
    Overview: (props: { tierWaitSeconds: unknown }) => {
      hoisted.tierWaits.push(props.tierWaitSeconds);
      return createElement(actual.Overview as never, props as never);
    },
  };
});

function signedInSession(): Session {
  const state: SessionState = { status: "signed_in", groups: [] };
  return {
    start: async () => state,
    getState: () => state,
    subscribe: () => () => {},
    getAccessToken: () => "token",
    isDemoUser: () => false,
    getDisplayName: () => "Signed in",
    signIn: async () => {},
    signOut: async () => {},
    dispose: () => {},
  };
}

afterEach(() => {
  cleanup();
  hoisted.tierWaits.length = 0;
  window.history.replaceState(null, "", "/");
});

describe("Property 5: wait times reach Overview", () => {
  it("passes any pair of tier waits to Overview keyed by tier 1 and 2", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 1, max: 3600 }),
        fc.integer({ min: 1, max: 3600 }),
        async (tier1WaitSeconds, tier2WaitSeconds) => {
          hoisted.tierWaits.length = 0;
          const config: WebConfig = {
            region: "us-east-1",
            apiUrl: "https://api.example.test",
            wsUrl: "wss://ws.example.test",
            userPoolId: "us-east-1_abc",
            userPoolClientId: "client",
            cognitoDomain: "auth.example.test",
            tier1WaitSeconds,
            tier2WaitSeconds,
          };
          const deps: AppDeps = {
            ...productionDeps,
            loadConfig: async () => ({ status: "ready", config }),
            createSession: signedInSession,
            createDataSource: () => createFixtureDataSource(),
            createWorker: () => ({ postMessage: () => {}, addEventListener: () => {}, terminate: () => {} }),
          };
          const view = render(
            <StrictMode>
              <App deps={deps} />
            </StrictMode>,
          );
          await waitFor(() => expect(hoisted.tierWaits.length).toBeGreaterThan(0));
          for (const waits of hoisted.tierWaits) expect(waits).toEqual({ 1: tier1WaitSeconds, 2: tier2WaitSeconds });
          view.unmount();
        },
      ),
      { numRuns: 100 },
    );
  }, 60_000);
});
