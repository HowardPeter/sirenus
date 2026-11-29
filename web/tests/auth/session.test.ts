import type { User, UserManager } from "oidc-client-ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSession, type SessionState } from "../../src/auth/session";
import type { WebConfig } from "../../src/config/load";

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

const ACCESS = jwt({ "cognito:groups": ["demo"], sub: "u1" });

function fakeManager(initial: User | null) {
  const handlers: { renewError: Array<(e: Error) => void>; userLoaded: Array<(u: User) => void> } = {
    renewError: [],
    userLoaded: [],
  };
  const um = {
    events: {
      addUserLoaded: (h: (u: User) => void) => handlers.userLoaded.push(h),
      addSilentRenewError: (h: (e: Error) => void) => handlers.renewError.push(h),
      addUserSignedOut: vi.fn(),
    },
    getUser: vi.fn(async () => initial),
    removeUser: vi.fn(async () => {}),
    startSilentRenew: vi.fn(),
    stopSilentRenew: vi.fn(),
    signinRedirect: vi.fn(async () => {}),
    signinSilent: vi.fn(async () => null as User | null),
    signinCallback: vi.fn(),
  };
  return { um: um as unknown as UserManager, handlers };
}

const user = (token = ACCESS) => ({ access_token: token, expired: false, state: undefined }) as unknown as User;
const loc = (path = "/", search = "") => ({
  origin: "https://app.example.test",
  pathname: path,
  search,
  href: `https://app.example.test${path}${search}`,
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
});

describe("session: browser storage (1.2)", () => {
  it("never writes access, id or refresh tokens to local or session storage", async () => {
    const written: string[] = [];
    const orig = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k, v) {
      written.push(String(v));
      return orig.call(this, k, v);
    });

    const REFRESH = "refresh-secret-value";
    const l = loc("/incident/x");
    const session = createSession(config, { location: l, replaceUrl: () => {}, navigate: () => {} });

    // Start sign-in: only PKCE state may land in storage.
    // signinRedirect never settles in jsdom (navigation is not implemented), so do not await it.
    let signInError: unknown;
    void session.signIn("/incident/x").catch((e: unknown) => {
      signInError = e;
    });
    const saved = await vi.waitFor(() => {
      if (signInError) throw signInError;
      for (const store of [sessionStorage, localStorage]) {
        const k = Object.keys(store).find((key) => key.startsWith("oidc."));
        if (k) return JSON.parse(store.getItem(k)!) as { id: string; nonce?: string };
      }
      throw new Error("no PKCE state yet");
    });

    const idToken = jwt({
      iss: `https://cognito-idp.${config.region}.amazonaws.com/${config.userPoolId}`,
      aud: config.userPoolClientId,
      sub: "u1",
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
      nonce: saved.nonce,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            access_token: ACCESS,
            id_token: idToken,
            refresh_token: REFRESH,
            token_type: "Bearer",
            expires_in: 3600,
          }),
          { headers: { "content-type": "application/json" } },
        ),
      ),
    );

    l.pathname = "/callback";
    l.search = `?code=abc&state=${saved.id}`;
    l.href = `https://app.example.test/callback${l.search}`;
    const result = await session.start();

    expect(result.status).toBe("signed_in");
    expect(session.getAccessToken()).toBe(ACCESS);
    for (const store of [localStorage, sessionStorage]) {
      const dump = JSON.stringify({ ...store });
      for (const secret of [ACCESS, idToken, REFRESH]) expect(dump).not.toContain(secret);
    }
    for (const v of written) for (const secret of [ACCESS, idToken, REFRESH]) expect(v).not.toContain(secret);
    session.dispose();
  });
});

describe("session: failed renewal (1.7)", () => {
  it("keeps the user and token, and only changes the status", async () => {
    const { um, handlers } = fakeManager(user());
    const session = createSession(config, { location: loc(), userManager: um });
    await session.start();
    const seen: SessionState[] = [];
    session.subscribe((s) => seen.push(s));

    handlers.renewError.forEach((h) => h(new Error("refresh expired")));

    expect(session.getState()).toEqual({ status: "renewal_failed", groups: ["demo"] });
    expect(session.getAccessToken()).toBe(ACCESS);
    expect(session.isDemoUser()).toBe(true);
    expect(seen).toHaveLength(1);
    expect(um.removeUser).not.toHaveBeenCalled();
    expect(um.signinRedirect).not.toHaveBeenCalled(); // sign-in only on the user's choice
  });

  it("ignores a renewal error when nobody is signed in", async () => {
    const { um, handlers } = fakeManager(null);
    const session = createSession(config, { location: loc(), userManager: um });
    await session.start();
    handlers.renewError.forEach((h) => h(new Error("x")));
    expect(session.getState().status).toBe("signed_out");
  });
});

describe("session: independence (1.6)", () => {
  it("two sessions hold their own user and state", async () => {
    const a = fakeManager(user());
    const b = fakeManager(null);
    const sa = createSession(config, { location: loc(), userManager: a.um, navigate: () => {} });
    const sb = createSession(config, { location: loc(), userManager: b.um, navigate: () => {} });
    await Promise.all([sa.start(), sb.start()]);
    const seenB: SessionState[] = [];
    sb.subscribe((s) => seenB.push(s));

    expect(sa.getAccessToken()).toBe(ACCESS);
    expect(sb.getAccessToken()).toBeNull();

    await sa.signOut();

    expect(sa.getAccessToken()).toBeNull();
    expect(sb.getState().status).toBe("signed_out");
    expect(seenB).toHaveLength(0);
    expect(b.um.removeUser).not.toHaveBeenCalled();
  });
});

/**
 * Exploration tests (spec control-room-ui-fix, task 2; Properties 2 and 3). They MUST fail on
 * unfixed code. The failed-callback App cases are in tests/app/sign-in-required.test.tsx.
 *
 * **Validates: Requirements 1.5, 1.6, 2.7, 2.8, 2.9**
 */
function pendingCallbackManager() {
  const { um } = fakeManager(null);
  const fake = um as unknown as {
    signinCallback: ReturnType<typeof vi.fn>;
    startSilentRenew: ReturnType<typeof vi.fn>;
    stopSilentRenew: ReturnType<typeof vi.fn>;
    signinRedirect: ReturnType<typeof vi.fn>;
  };
  const renew: string[] = [];
  fake.startSilentRenew = vi.fn(() => void renew.push("start"));
  fake.stopSilentRenew = vi.fn(() => void renew.push("stop"));
  let resolve!: (u: User) => void;
  // The library deletes PKCE state on the first exchange, so a second exchange rejects.
  let calls = 0;
  fake.signinCallback = vi.fn(() => {
    calls += 1;
    if (calls > 1) return Promise.reject(new Error("No matching state found in storage"));
    return new Promise<User>((r) => (resolve = r));
  });
  return { um, fake, renew, resolve: (u: User) => resolve(u) };
}

const callbackLoc = () => loc("/callback", "?code=abc&state=xyz");
const returning = () => ({ ...user(), state: { returnTo: "/incidents/i1" } }) as unknown as User;

describe("session: single-flight start (2.8, 1.5)", () => {
  it("two concurrent start() calls exchange the callback once and return equal results", async () => {
    const { um, fake, resolve } = pendingCallbackManager();
    const replaceUrl = vi.fn();
    const session = createSession(config, { location: callbackLoc(), replaceUrl, userManager: um });

    const first = session.start();
    const second = session.start();
    resolve(returning());
    const [a, b] = await Promise.all([first, second]);

    expect(fake.signinCallback).toHaveBeenCalledTimes(1);
    expect(a).toEqual(b);
    expect(a.status).toBe("signed_in");
    expect(replaceUrl).toHaveBeenCalledWith("/incidents/i1");
    expect(fake.signinRedirect).not.toHaveBeenCalled();
  });
});

describe("session: renew follows mount (2.9, 1.6)", () => {
  it("start, dispose, start while the callback is pending leaves silent renew running", async () => {
    const { um, renew, resolve } = pendingCallbackManager();
    const session = createSession(config, { location: callbackLoc(), replaceUrl: () => {}, userManager: um });

    const first = session.start();
    session.dispose();
    const second = session.start();

    expect(renew.at(-1)).toBe("start");
    resolve(returning());
    await Promise.all([first, second]);
    expect(renew.at(-1)).toBe("start");
  });

  it("start after dispose on a settled session runs silent renew again", async () => {
    const { um, renew } = pendingCallbackManager();
    const session = createSession(config, { location: loc(), userManager: um });
    await session.start();
    session.dispose();
    await session.start();
    expect(renew.at(-1)).toBe("start");
  });
});

describe("session: no redirect while loading (2.7)", () => {
  it("starts no signinRedirect while start() is pending", async () => {
    const { um, fake, resolve } = pendingCallbackManager();
    const session = createSession(config, { location: callbackLoc(), replaceUrl: () => {}, userManager: um });

    const pending = session.start();
    void session.start();
    expect(session.getState().status).toBe("loading");
    expect(fake.signinRedirect).not.toHaveBeenCalled();

    resolve(returning());
    await pending;
    expect(fake.signinRedirect).not.toHaveBeenCalled();
  });
});

/**
 * Preservation tests (spec control-room-ui-fix, task 6; Property 6). Written on unfixed code and
 * must pass before and after the fix. In-memory tokens (3.2) and kept data after a failed renewal
 * (3.3) are already covered above ("session: browser storage", "session: failed renewal").
 *
 * **Validates: Requirements 3.1, 3.2, 3.3**
 */
describe("session: redirect and logout URIs (3.1)", () => {
  const origins = ["https://app.example.test", "http://localhost:5173", "https://d111.cloudfront.net"];

  it.each(origins)("authorize request carries redirect_uri = %s/callback", async (origin) => {
    const { UserManager: UM } = await import("oidc-client-ts");
    let authorizeUrl = "";
    vi.spyOn(UM.prototype, "signinRedirect").mockImplementation(async function (this: UserManager, args) {
      // The authorize URL is built by the library's OidcClient from the session's settings.
      const client = (this as unknown as { _client: { createSigninRequest(a: object): Promise<{ url: string }> } })._client;
      authorizeUrl = (await client.createSigninRequest(args ?? {})).url;
    });
    const session = createSession(config, {
      location: { ...loc(), origin, href: `${origin}/` },
      replaceUrl: () => {},
      navigate: () => {},
    });
    await session.signIn("/review");

    const url = new URL(authorizeUrl);
    expect(url.origin + url.pathname).toBe("https://auth.example.test/oauth2/authorize");
    expect(url.searchParams.get("redirect_uri")).toBe(`${origin}/callback`);
    expect(url.searchParams.get("client_id")).toBe("client");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    session.dispose();
  });

  it.each(origins)("sign-out goes to the hosted logout with logout_uri = %s/", async (origin) => {
    const { um } = fakeManager(user());
    const navigate = vi.fn();
    const session = createSession(config, { location: { ...loc(), origin, href: `${origin}/` }, userManager: um, navigate });
    await session.start();
    await session.signOut();

    expect(navigate).toHaveBeenCalledTimes(1);
    const url = new URL(navigate.mock.calls[0]?.[0] as string);
    expect(url.origin + url.pathname).toBe("https://auth.example.test/logout");
    expect(url.searchParams.get("client_id")).toBe("client");
    expect(url.searchParams.get("logout_uri")).toBe(`${origin}/`);
    expect(session.getState()).toEqual({ status: "signing_out", groups: [] });
    expect(session.getAccessToken()).toBeNull();
    expect((um as unknown as { stopSilentRenew: () => void }).stopSilentRenew).toHaveBeenCalled();
  });

  it("a visit without a session on a guarded path ends signed out so the guard signs in", async () => {
    const { um } = fakeManager(null);
    const session = createSession(config, { location: loc("/review"), userManager: um });
    expect(await session.start()).toEqual({ status: "signed_out", groups: [] });
  });
});

describe("session: signing_out is terminal", () => {
  type Fake = ReturnType<typeof fakeManager>;
  const raw = (f: Fake) => f.um as unknown as { signinRedirect: ReturnType<typeof vi.fn>; getUser: ReturnType<typeof vi.fn>; signinSilent: ReturnType<typeof vi.fn> };
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  };

  it("signIn() and start() after signOut() start no redirect; the only navigation is the logout URL", async () => {
    const f = fakeManager(user());
    const navigate = vi.fn();
    const session = createSession(config, { location: loc("/incidents"), userManager: f.um, navigate });
    await session.start();
    await session.signOut();
    await session.signIn();
    await session.start();

    expect(raw(f).signinRedirect).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(new URL(navigate.mock.calls[0]?.[0] as string).pathname).toBe("/logout");
    expect(session.getState().status).toBe("signing_out");
  });

  it("a renew() whose signinSilent resolves after signOut() brings nothing back", async () => {
    const f = fakeManager(user());
    const silent = deferred<User | null>();
    raw(f).signinSilent.mockReturnValue(silent.promise);
    const session = createSession(config, { location: loc("/incidents"), userManager: f.um, navigate: () => {} });
    await session.start();

    const renewing = session.renew!();
    await session.signOut();
    silent.resolve(user(jwt({ "cognito:groups": ["demo"], sub: "late" })));

    expect(await renewing).toBe(false);
    expect(session.getState()).toEqual({ status: "signing_out", groups: [] });
    expect(session.getAccessToken()).toBeNull();
    expect(raw(f).signinRedirect).not.toHaveBeenCalled();
  });

  it("a late userLoaded event is ignored", async () => {
    const f = fakeManager(user());
    const session = createSession(config, { location: loc("/incidents"), userManager: f.um, navigate: () => {} });
    await session.start();
    await session.signOut();
    f.handlers.userLoaded.forEach((h) => h(user()));

    expect(session.getState().status).toBe("signing_out");
    expect(session.getAccessToken()).toBeNull();
  });

  it("a start() still waiting on getUser cannot publish signed_out or signed_in after signOut()", async () => {
    const f = fakeManager(null);
    const pendingUser = deferred<User | null>();
    raw(f).getUser.mockReturnValue(pendingUser.promise);
    const session = createSession(config, { location: loc("/incidents"), userManager: f.um, navigate: () => {} });
    const starting = session.start();
    await session.signOut();
    pendingUser.resolve(user());
    await starting;

    expect(session.getState().status).toBe("signing_out");
    expect(session.getAccessToken()).toBeNull();
  });
});

describe("session: getDisplayName (control-room-ux 1.2)", () => {
  const withProfile = (profile?: Record<string, unknown>) =>
    ({ access_token: ACCESS, expired: false, state: undefined, profile }) as unknown as User;

  async function nameFor(u: User | null): Promise<string> {
    const { um } = fakeManager(u);
    const session = createSession(config, { location: loc(), userManager: um });
    await session.start();
    const name = session.getDisplayName();
    session.dispose();
    return name;
  }

  it("returns the `name` claim first", async () => {
    expect(await nameFor(withProfile({ name: "Ada Lovelace", email: "ada@example.test" }))).toBe("Ada Lovelace");
  });

  it("falls back to `email` when `name` is missing or blank", async () => {
    expect(await nameFor(withProfile({ email: "ada@example.test" }))).toBe("ada@example.test");
    expect(await nameFor(withProfile({ name: "  ", email: "ada@example.test" }))).toBe("ada@example.test");
  });

  it("falls back to \"Signed in\" with no usable claim, no profile, or no user", async () => {
    expect(await nameFor(withProfile({ name: 42, email: null }))).toBe("Signed in");
    expect(await nameFor(withProfile(undefined))).toBe("Signed in");
    expect(await nameFor(null)).toBe("Signed in");
  });
});
