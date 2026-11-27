/**
 * Router exploration test (spec control-room-ui-fix, task 3; Property 1).
 * Boots the real entry (`src/main.tsx`, StrictMode on) on `/callback` with the wanted path seeded
 * as `returnTo`, with every network call mocked, then checks which screen the path chooses and that
 * select, back and the header nav change the path without a reload. On unfixed code it fails at the
 * first render ("live Data_Source is not wired yet") and, past that, there is no router.
 *
 * **Validates: Requirements 1.2, 2.2, 2.3, 2.4, 2.5, 2.6**
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../../src/auth/session";
import type { WebConfig } from "../../src/config/load";
import { labels } from "../../src/text/ui-text";

const hoisted = vi.hoisted(() => ({ mounted: [] as unknown[] }));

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

const b64url = (o: unknown) =>
  btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (claims: Record<string, unknown>) => `${b64url({ alg: "none" })}.${b64url(claims)}.sig`;
const ACCESS = jwt({ "cognito:groups": ["operator"], sub: "u1" });

const OPEN_ID = "inc-1";
const summary = {
  incidentId: OPEN_ID,
  status: "open" as const,
  summary: "Burn rate alarm",
  occurredAt: "2026-01-01T10:00:00.000Z",
};

async function seedPkceState(returnTo: string): Promise<{ id: string; nonce?: string }> {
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
      if (pathname === "/v0/review") return json({ items: [] });
      if (pathname.startsWith("/v0/incidents/") && !pathname.endsWith("/context")) {
        return json({ incident: summary, timeline: [], serverTime: Date.now() });
      }
    }
    return new Response("not found", { status: 404 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Signs in through the callback with `returnTo`, mounts the real entry, waits for the shell. */
async function boot(returnTo: string) {
  const saved = await seedPkceState(returnTo);
  const fetchMock = mockNetwork(saved.nonce);
  window.history.replaceState(null, "", `/callback?code=abc&state=${saved.id}`);
  await import("../../src/main");
  const root = hoisted.mounted[0] as ReactElement;
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    render(root);
  } finally {
    errors.mockRestore();
  }
  await screen.findByRole("navigation", undefined, { timeout: 4000 });
  return { fetchMock };
}

const path = () => window.location.pathname;
const overview = () => screen.queryByTestId("overview-health");
const review = () => screen.queryByTestId("review-screen");
const incident = () => screen.queryByLabelText(labels.incident);

beforeEach(() => {
  hoisted.mounted.length = 0;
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

describe("the path chooses the screen", () => {
  it.each([
    ["/", "overview"],
    ["/review", "review"],
    ["/review/", "review"],
    [`/incidents/${OPEN_ID}`, "incident"],
    ["/nope", "overview"],
    ["/incidents/a/b", "overview"],
    ["/incidents/%E0%A4%A", "overview"],
  ])("%s shows %s, address bar unchanged, no callback left (2.2, 2.5, 2.6)", async (target, expected) => {
    await boot(target);
    const shown = { overview: overview, review: review, incident: incident } as const;
    await waitFor(() => expect(shown[expected as keyof typeof shown]()).toBeInTheDocument(), { timeout: 4000 });
    for (const [name, find] of Object.entries(shown)) {
      if (name !== expected) expect(find()).not.toBeInTheDocument();
    }
    expect(path()).toBe(target);
    expect(window.location.search).toBe("");
  });

  it("decodes the incident id before asking for it (2.2)", async () => {
    const { fetchMock } = await boot("/incidents/inc%201");
    await waitFor(() => expect(incident()).toBeInTheDocument(), { timeout: 4000 });
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.endsWith("/v0/incidents/inc%201"))).toBe(true);
    expect(urls.some((u) => u.includes("%25"))).toBe(false);
  });
});

describe("navigation without a reload", () => {
  it("select goes to /incidents/:id and back returns to / (1.2, 2.3)", async () => {
    await boot("/");
    const list = await screen.findByTestId("open-list", undefined, { timeout: 4000 });
    fireEvent.click(within(list).getAllByRole("link")[0]!);
    await waitFor(() => expect(path()).toBe(`/incidents/${OPEN_ID}`));
    await waitFor(() => expect(incident()).toBeInTheDocument());
    expect(overview()).not.toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: labels.overview }));
    await waitFor(() => expect(path()).toBe("/"));
    await waitFor(() => expect(overview()).toBeInTheDocument());
    expect(incident()).not.toBeInTheDocument();
  });

  it("header nav changes the screen and the path, and the click is not left to the browser (2.4)", async () => {
    await boot("/");
    const nav = screen.getByRole("navigation");

    // fireEvent returns false when the click's default action (a page load) was prevented.
    expect(fireEvent.click(within(nav).getByRole("link", { name: labels.review }))).toBe(false);
    await waitFor(() => expect(path()).toBe("/review"));
    await waitFor(() => expect(review()).toBeInTheDocument());
    expect(overview()).not.toBeInTheDocument();

    expect(fireEvent.click(within(nav).getByRole("link", { name: labels.overview }))).toBe(false);
    await waitFor(() => expect(path()).toBe("/"));
    await waitFor(() => expect(overview()).toBeInTheDocument());
  });

  it("browser back and forward switch screens (2.2)", async () => {
    await boot("/");
    const nav = screen.getByRole("navigation");
    fireEvent.click(within(nav).getByRole("link", { name: labels.review }));
    await waitFor(() => expect(review()).toBeInTheDocument());

    act(() => window.history.back());
    await waitFor(() => expect(path()).toBe("/"));
    await waitFor(() => expect(overview()).toBeInTheDocument());
    expect(review()).not.toBeInTheDocument();

    act(() => window.history.forward());
    await waitFor(() => expect(path()).toBe("/review"));
    await waitFor(() => expect(review()).toBeInTheDocument());
  });
});
