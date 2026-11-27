/**
 * Entry exploration test (spec control-room-ui-fix, task 1; Properties 1 and 5).
 * Renders the real entry (`src/main.tsx`, StrictMode on) on `/callback` with PKCE state seeded
 * and every network call mocked. On unfixed code it fails with "live Data_Source is not wired yet".
 *
 * **Validates: Requirements 1.1, 1.5, 1.7, 2.1, 2.10, 2.17**
 */
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../../src/auth/session";
import type { WebConfig } from "../../src/config/load";
import { labels } from "../../src/text/ui-text";

const hoisted = vi.hoisted(() => ({
  mounted: [] as unknown[],
  tierWaits: [] as unknown[],
}));

// Capture what main.tsx mounts instead of letting it call createRoot on #root.
vi.mock("react-dom/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom/client")>();
  return {
    ...actual,
    createRoot: ((container: Element, options?: unknown) => {
      if (container instanceof Element && container.id === "root") {
        return { render: (el: unknown) => void hoisted.mounted.push(el), unmount: () => {} };
      }
      return (actual.createRoot as (c: Element, o?: unknown) => unknown)(container, options);
    }) as unknown as typeof actual.createRoot,
  };
});

// Observe the props Overview receives; the real component still renders.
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

const TIER1 = 75;
const TIER2 = 40;
const config: WebConfig = {
  region: "us-east-1",
  apiUrl: "https://api.example.test",
  wsUrl: "wss://ws.example.test",
  userPoolId: "us-east-1_abc",
  userPoolClientId: "client",
  cognitoDomain: "auth.example.test",
  tier1WaitSeconds: TIER1,
  tier2WaitSeconds: TIER2,
};

const b64url = (o: unknown) =>
  btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (claims: Record<string, unknown>) => `${b64url({ alg: "none" })}.${b64url(claims)}.sig`;
const ACCESS = jwt({ "cognito:groups": ["operator"], sub: "u1" });

const RETURN_TO = "/";
const INCIDENT_ID = "inc-1";
const summary = {
  incidentId: INCIDENT_ID,
  status: "open" as const,
  summary: "Burn rate alarm",
  occurredAt: "2026-01-01T10:00:00.000Z",
};

/** Starts a real sign-in so oidc-client-ts writes PKCE state to sessionStorage, then reads it back. */
async function seedPkceState(returnTo?: string): Promise<{ id: string; nonce?: string }> {
  const seeder = createSession(config, { navigate: () => {} });
  let failure: unknown;
  void seeder.signIn(returnTo).catch((e: unknown) => {
    failure = e;
  });
  return vi.waitFor(() => {
    if (failure) throw failure;
    for (const store of [sessionStorage, localStorage]) {
      const key = Object.keys(store).find((k) => k.startsWith("oidc."));
      if (key) return JSON.parse(store.getItem(key)!) as { id: string; nonce?: string };
    }
    throw new Error("no PKCE state yet");
  });
}

function mockNetwork(nonce: string | undefined): ReturnType<typeof vi.fn> {
  const json = (body: unknown) =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const idToken = jwt({
    iss: `https://cognito-idp.${config.region}.amazonaws.com/${config.userPoolId}`,
    aud: config.userPoolClientId,
    sub: "u1",
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
    ...(nonce !== undefined ? { nonce } : {}),
  });
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/config.json")) return json(config);
    if (url.includes("/oauth2/token")) {
      return json({
        access_token: ACCESS,
        id_token: idToken,
        refresh_token: "refresh-value",
        token_type: "Bearer",
        expires_in: 3600,
      });
    }
    if (url.startsWith(config.apiUrl)) {
      const { pathname, searchParams } = new URL(url);
      if (pathname === "/v0/incidents") {
        const incidents = searchParams.get("status") === "open" ? [summary] : [];
        return json({ incidents, serverTime: Date.now() });
      }
      if (pathname === "/v0/review") return json({ incidents: [], averages: null });
      if (pathname.startsWith("/v0/incidents/") && !pathname.endsWith("/context")) {
        return json({ incident: summary, timeline: [], serverTime: Date.now() });
      }
      return json({ incidents: [], serverTime: Date.now() });
    }
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  hoisted.mounted.length = 0;
  hoisted.tierWaits.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("production entry after sign-in (StrictMode)", () => {
  it("renders Overview, replaces the URL with returnTo and passes the config waits", async () => {
    const saved = await seedPkceState(RETURN_TO);
    mockNetwork(saved.nonce);
    window.history.replaceState(null, "", `/callback?code=abc&state=${saved.id}`);

    await import("../../src/main");
    expect(hoisted.mounted).toHaveLength(1);
    const root = hoisted.mounted[0] as ReactElement;

    // 1.1 / 2.1: the first render after sign-in must not throw ("not wired yet").
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(root)).not.toThrow();
    errors.mockRestore();

    // 2.1: Overview is on screen.
    await waitFor(() => expect(screen.getByTestId("overview-health")).toBeInTheDocument(), { timeout: 4000 });
    expect(screen.queryByTestId("overview-error")).not.toBeInTheDocument();

    // 1.5 / 2.10: the callback was exchanged and the URL replaced with returnTo.
    expect(`${window.location.pathname}${window.location.search}`).toBe(RETURN_TO);

    // 2.12 to 2.14: interim ports never throw and never show the blocked-popup notice.
    expect(() => fireEvent.click(screen.getByRole("button", { name: labels.openLight }))).not.toThrow();
    expect(screen.queryByText(labels.popupBlocked)).not.toBeInTheDocument();

    // 1.7 / 2.17: Overview received the tier waits from config.json, keyed by tier.
    expect(hoisted.tierWaits.length).toBeGreaterThan(0);
    for (const waits of hoisted.tierWaits) expect(waits).toEqual({ 1: TIER1, 2: TIER2 });
  });
});

describe("reload on /incidents/:id (StrictMode)", () => {
  it("signs in again and shows the same incident through returnTo (2.5, 2.6, 2.10)", async () => {
    const incidentPath = `/incidents/${INCIDENT_ID}`;
    // The reload hits the guard on the incident path; sign-in keeps that path as returnTo.
    window.history.replaceState(null, "", incidentPath);
    const saved = await seedPkceState();
    mockNetwork(saved.nonce);
    window.history.replaceState(null, "", `/callback?code=abc&state=${saved.id}`);

    await import("../../src/main");
    expect(hoisted.mounted).toHaveLength(1);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(() => render(hoisted.mounted[0] as ReactElement)).not.toThrow();
    } finally {
      errors.mockRestore();
    }

    await waitFor(() => expect(screen.getByLabelText(labels.incident)).toBeInTheDocument(), { timeout: 4000 });
    expect(screen.queryByTestId("overview-health")).not.toBeInTheDocument();
    expect(window.location.pathname).toBe(incidentPath);
  });
});
