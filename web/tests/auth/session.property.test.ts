import fc from "fast-check";
import type { User, UserManager } from "oidc-client-ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSession } from "../../src/auth/session";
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
const ACCESS = `${b64url({ alg: "none" })}.${b64url({ sub: "u1" })}.sig`;

/** A fake UserManager that records renew calls and settles the callback on demand. */
function fakeManager() {
  let running = false;
  let release: (u: User) => void = () => {};
  const gate = new Promise<User>((resolve) => {
    release = resolve;
  });
  const um = {
    events: { addUserLoaded: vi.fn(), addSilentRenewError: vi.fn(), addUserSignedOut: vi.fn() },
    getUser: vi.fn(async () => null),
    removeUser: vi.fn(async () => {}),
    startSilentRenew: vi.fn(() => {
      running = true;
    }),
    stopSilentRenew: vi.fn(() => {
      running = false;
    }),
    signinRedirect: vi.fn(async () => {}),
    signinCallback: vi.fn(() => gate),
  };
  const user = { access_token: ACCESS, expired: false, state: { returnTo: "/" } } as unknown as User;
  return { um: um as unknown as UserManager, mocks: um, isRunning: () => running, settle: () => release(user) };
}

const callbackLocation = {
  origin: "https://app.example.test",
  pathname: "/callback",
  search: "?code=abc&state=s",
  href: "https://app.example.test/callback?code=abc&state=s",
};

afterEach(() => vi.restoreAllMocks());

describe("session properties", () => {
  /**
   * Property 3.
   * **Validates: Requirements 2.9**
   */
  it("silent renew runs iff the last call was start(), for any start/dispose interleaving", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }), async (ops) => {
        const fake = fakeManager();
        const session = createSession(config, {
          location: callbackLocation,
          replaceUrl: () => {},
          navigate: () => {},
          userManager: fake.um,
        });
        const starts: Promise<unknown>[] = [];
        for (const isStart of ops) {
          if (isStart) starts.push(session.start());
          else session.dispose();
        }
        // Checked while the callback is still pending, then again once it settles.
        const expected = ops[ops.length - 1]!;
        expect(fake.isRunning()).toBe(expected);
        fake.settle();
        await Promise.all(starts);
        expect(fake.isRunning()).toBe(expected);
      }),
      { numRuns: 100 },
    );
  });

  /**
   * Property 2.
   * **Validates: Requirements 2.7, 2.8**
   */
  it("exchanges the code once for any number of concurrent start() calls", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 10 }), async (n) => {
        const fake = fakeManager();
        const replaced: string[] = [];
        const session = createSession(config, {
          location: callbackLocation,
          replaceUrl: (p) => void replaced.push(p),
          navigate: () => {},
          userManager: fake.um,
        });
        const calls = Array.from({ length: n }, () => session.start());
        fake.settle();
        const results = await Promise.all(calls);
        expect(fake.mocks.signinCallback).toHaveBeenCalledTimes(1);
        for (const r of results) expect(r).toEqual(results[0]);
        expect(results[0]!.status).toBe("signed_in");
        expect(replaced).toEqual(["/"]);
        expect(fake.mocks.signinRedirect).not.toHaveBeenCalled();
        session.dispose();
      }),
      { numRuns: 100 },
    );
  });
});
