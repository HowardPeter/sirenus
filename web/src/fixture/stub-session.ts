import type { Session, SessionState } from "../auth/session";

/** Session of Fixture_Mode: always signed in, no token, no redirect (12.1). */
export function createStubSession(options: {
  readonly groups: readonly string[];
  /** Called by Sign out, which only shows a notice here. */
  readonly onSignOut: () => void;
}): Session {
  const state: SessionState = { status: "signed_in", groups: options.groups };
  return {
    start: async () => state,
    getState: () => state,
    subscribe: () => () => undefined,
    getAccessToken: () => null,
    isDemoUser: () => options.groups.includes("demo"),
    getDisplayName: () => "demo",
    signIn: async () => undefined,
    signOut: async () => options.onSignOut(),
    dispose: () => undefined,
  };
}
