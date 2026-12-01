/**
 * Cognito session (design "Auth", requirements 1.1 to 1.7).
 * Authorization code with PKCE through oidc-client-ts. Tokens live in an
 * in-memory user store; only the transient PKCE state uses `sessionStorage`
 * (1.2). Each createSession call owns its own store, so sessions are
 * independent (1.6). Screens never see a token: the live Data_Source calls
 * `getAccessToken` (1.4, 18.3).
 */
import { InMemoryWebStorage, UserManager, WebStorageStateStore, type User } from "oidc-client-ts";
import { replaceUrl as replaceHistoryUrl } from "../app/history";
import { UNGUARDED_PATHS } from "../app/routes";
import type { WebConfig } from "../config/load";
import { labels } from "../text/ui-text";

export type SessionStatus =
  | "loading" // callback or first check in progress
  | "signed_out" // no session; the guard sends the visitor to sign in
  | "signed_in"
  | "signing_out" // tokens removed, leaving for hosted logout; terminal, the guard never signs in
  | "renewal_failed" // 1.7: keep screen and data, notice shown, sign-in on user choice
  | "sign_in_failed"; // callback failed (2.18): standalone notice, sign-in only on the user's click

export interface SessionState {
  status: SessionStatus;
  groups: readonly string[];
}

export interface Session {
  /** Completes a sign-in callback if the URL holds one, else checks for a user. */
  start(): Promise<SessionState>;
  getState(): SessionState;
  subscribe(listener: (state: SessionState) => void): () => void;
  /** Access token for API calls; null when signed out. Kept after a failed renewal. */
  getAccessToken(): string | null;
  isDemoUser(): boolean;
  /**
   * Renews the access token now with the refresh token (1.3). True when a new token is available
   * through `getAccessToken`. On failure the status becomes `renewal_failed` (1.7) and it returns false.
   */
  renew?(): Promise<boolean>;
  /** Read-only name for the user menu: ID token `name`, else `email`, else "Signed in". Never a token. */
  getDisplayName(): string;
  /** Redirects to Cognito sign-in. Called by the guard or by the user's choice. */
  signIn(returnTo?: string): Promise<void>;
  signOut(): Promise<void>;
  /** Stops the renewal timer; `start()` restarts it. */
  dispose(): void;
}

export const CALLBACK_PATH = "/callback";
export const DEMO_GROUP = "demo";

export interface SessionOptions {
  /** Defaults to `window.location`; injectable for tests. */
  location?: Pick<Location, "origin" | "pathname" | "search" | "href">;
  /** Replaces the callback URL after sign-in. Defaults to the history module's `replaceUrl`. */
  replaceUrl?: (path: string) => void;
  /** Navigates away for sign-out. Defaults to `location.assign`. */
  navigate?: (url: string) => void;
  /** Test seam: supply a ready UserManager. */
  userManager?: UserManager;
}

/** Reads `cognito:groups` from an access token. Bad input gives an empty list. */
export function readGroups(accessToken: string): string[] {
  const part = accessToken.split(".")[1];
  if (!part) return [];
  try {
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
    const claims: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof claims !== "object" || claims === null) return [];
    const groups = (claims as Record<string, unknown>)["cognito:groups"];
    return Array.isArray(groups) ? groups.filter((g): g is string => typeof g === "string") : [];
  } catch {
    return [];
  }
}

/** `name`, else `email` (non-empty strings only), else the fallback text. */
export function displayNameOf(profile: Record<string, unknown> | undefined): string {
  for (const key of ["name", "email"]) {
    const value = profile?.[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return labels.signedInFallback;
}

export type GuardDecision = "render" | "wait" | "sign_in" | "sign_in_required";

/**
 * Route guard. `/light` and its sub-paths always render. A guarded path waits
 * while loading, renders when signed in (also after a failed renewal, so the
 * screen and data stay, 1.7), and starts sign-in for a visitor without a session (1.1).
 * A failed callback never starts a sign-in by itself: `sign_in_required` (1.8, 2.18).
 */
export function guardDecision(path: string, status: SessionStatus): GuardDecision {
  if (UNGUARDED_PATHS.some((p) => path === p || path.startsWith(`${p}/`))) return "render";
  if (status === "loading" || status === "signing_out") return "wait";
  if (status === "signed_out") return "sign_in";
  if (status === "sign_in_failed") return "sign_in_required";
  return "render";
}

function domainBase(cognitoDomain: string): string {
  const withScheme = /^https?:\/\//.test(cognitoDomain) ? cognitoDomain : `https://${cognitoDomain}`;
  return withScheme.replace(/\/+$/, "");
}

function createUserManager(config: WebConfig, origin: string): UserManager {
  const base = domainBase(config.cognitoDomain);
  const issuer = `https://cognito-idp.${config.region}.amazonaws.com/${config.userPoolId}`;
  return new UserManager({
    authority: issuer,
    client_id: config.userPoolClientId,
    redirect_uri: `${origin}${CALLBACK_PATH}`,
    response_type: "code",
    scope: "openid",
    // Cognito serves its endpoints on the hosted-UI domain.
    metadata: {
      issuer,
      authorization_endpoint: `${base}/oauth2/authorize`,
      token_endpoint: `${base}/oauth2/token`,
      userinfo_endpoint: `${base}/oauth2/userInfo`,
      jwks_uri: `${issuer}/.well-known/jwks.json`,
    },
    // Tokens in memory only (1.2); PKCE state keeps the default sessionStorage.
    userStore: new WebStorageStateStore({ store: new InMemoryWebStorage() }),
    automaticSilentRenew: true, // renews with the refresh token before expiry (1.3)
    monitorSession: false,
    loadUserInfo: false,
  });
}

export function createSession(config: WebConfig, options: SessionOptions = {}): Session {
  const loc = options.location ?? window.location;
  const um = options.userManager ?? createUserManager(config, loc.origin);
  const replaceUrl = options.replaceUrl ?? replaceHistoryUrl;
  const navigate = options.navigate ?? ((url: string) => window.location.assign(url));

  let state: SessionState = { status: "loading", groups: [] };
  let user: User | null = null;
  const listeners = new Set<(s: SessionState) => void>();

  // `signing_out` is terminal: once set, no status, user or sign-in redirect may follow.
  const leaving = () => state.status === "signing_out";

  const publish = (next: SessionState) => {
    if (leaving()) return;
    state = next;
    for (const l of [...listeners]) l(state);
  };

  const accept = (u: User) => {
    if (leaving()) return;
    user = u;
    publish({ status: "signed_in", groups: readGroups(u.access_token) });
  };

  // While the callback runs, `start()` publishes after the URL is replaced (2.6, 2.7).
  let exchanging = false;
  um.events.addUserLoaded((u) => {
    if (leaving()) return;
    if (exchanging) user = u;
    else accept(u);
  });
  // 1.7: keep the user (token, screen, data); only the status changes.
  um.events.addSilentRenewError(() => {
    if (user) publish({ status: "renewal_failed", groups: state.groups });
  });
  um.events.addUserSignedOut(() => {
    if (user) publish({ status: "renewal_failed", groups: state.groups });
  });

  const signIn = async (returnTo?: string) => {
    if (leaving()) return; // signinRedirect bypasses publish, so guard it here
    // Never return to the callback URL itself (2.7).
    const target = returnTo ?? (loc.pathname === CALLBACK_PATH ? "/" : `${loc.pathname}${loc.search}`);
    await um.signinRedirect({ state: { returnTo: target } });
  };

  const run = async (): Promise<SessionState> => {
    if (loc.pathname === CALLBACK_PATH && state.status === "sign_in_failed") return state;
    if (user && state.status === "signed_in") return state;
    if (loc.pathname === CALLBACK_PATH) {
      exchanging = true;
      try {
        if (!/[?&]code=/.test(loc.search)) throw new Error("no code in callback");
        const u = await um.signinCallback(loc.href);
        if (!u) throw new Error("no user from callback");
        if (leaving()) return state;
        user = u;
        const returnTo = (u.state as { returnTo?: unknown } | undefined)?.returnTo;
        replaceUrl(typeof returnTo === "string" && returnTo.startsWith("/") ? returnTo : "/");
        accept(u);
      } catch {
        user = null;
        replaceUrl("/");
        publish({ status: "sign_in_failed", groups: [] });
      } finally {
        exchanging = false;
      }
      return state;
    }
    try {
      const existing = await um.getUser();
      if (existing && !existing.expired) accept(existing);
      else publish({ status: "signed_out", groups: [] });
    } catch {
      publish({ status: "signed_out", groups: [] });
    }
    return state;
  };

  let pending: Promise<SessionState> | null = null;

  return {
    start() {
      if (leaving()) return Promise.resolve(state);
      // Renew is (re)started first, on every branch: StrictMode calls dispose() then start()
      // while the first start is still pending (2.9). The library start is idempotent.
      try {
        void um.startSilentRenew();
      } catch {
        /* renew is best effort */
      }
      if (pending) return pending;
      const p = run().finally(() => {
        if (pending === p) pending = null;
      });
      pending = p;
      return p;
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getAccessToken: () => user?.access_token ?? null,
    isDemoUser: () => state.groups.includes(DEMO_GROUP),
    getDisplayName: () => displayNameOf(user?.profile),
    async renew() {
      if (!user) return false;
      try {
        const u = await um.signinSilent();
        if (!u) throw new Error("no user from renewal");
        if (leaving()) return false;
        accept(u);
        return true;
      } catch {
        if (user) publish({ status: "renewal_failed", groups: state.groups });
        return false;
      }
    },
    signIn,
    async signOut() {
      user = null;
      // Lock first so a renewal or load already in flight cannot bring the user back during the awaits.
      publish({ status: "signing_out", groups: [] });
      um.stopSilentRenew();
      await um.removeUser();
      const logoutUri = encodeURIComponent(`${loc.origin}/`);
      navigate(
        `${domainBase(config.cognitoDomain)}/logout?client_id=${encodeURIComponent(config.userPoolClientId)}&logout_uri=${logoutUri}`,
      );
    },
    dispose() {
      // Subscribers remove themselves; clearing would drop a surviving mount's listener.
      um.stopSilentRenew();
    },
  };
}
