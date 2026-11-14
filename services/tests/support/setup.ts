// Vitest setup file: no-network and no-credentials guard (Requirements 18.15, 18.16).
// Runs before every test file. Records every outbound attempt, throws on it,
// and fails the running test in a global afterEach even if the code under
// test swallowed the thrown error.
import net from "node:net";
import { afterEach } from "vitest";

for (const key of [
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_PROFILE",
]) {
  delete process.env[key];
}
process.env["AWS_EC2_METADATA_DISABLED"] = "true";

// The recorder lives on globalThis so a test importing this module and the
// setup run itself always share one list, whatever the module graph does.
const RECORDER_KEY = Symbol.for("sirenus.test-support.network-guard");
type GuardGlobal = typeof globalThis & { [RECORDER_KEY]?: string[] };
const guardGlobal = globalThis as GuardGlobal;
const attempts: string[] = (guardGlobal[RECORDER_KEY] ??= []);

/** Attempts recorded since the last reset, in call order. */
export function recordedAttempts(): readonly string[] {
  return [...attempts];
}

/** Records one attempted outbound call. */
export function recordAttempt(description: string): void {
  attempts.push(description);
}

/** Clears the recorder. */
export function resetAttempts(): void {
  attempts.length = 0;
}

/** Throws an error listing each recorded attempt; does nothing when none. */
export function assertNoAttempts(): void {
  if (attempts.length === 0) return;
  const lines = attempts.map((a, i) => `  ${i + 1}. ${a}`).join("\n");
  throw new Error(
    `Test attempted ${attempts.length} outbound network or AWS call(s):\n${lines}`,
  );
}

function describeFetchTarget(input: unknown): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  if (typeof input === "object" && input !== null && "url" in input) {
    return String((input as { url: unknown }).url);
  }
  return String(input);
}

globalThis.fetch = ((input: unknown): Promise<Response> => {
  const description = `fetch attempted: ${describeFetchTarget(input)}`;
  recordAttempt(description);
  throw new Error(description);
}) as typeof fetch;

function describeConnectTarget(args: unknown[]): string {
  const first = args[0];
  if (Array.isArray(first)) return describeConnectTarget(first);
  if (typeof first === "object" && first !== null) {
    const o = first as { host?: unknown; port?: unknown; path?: unknown };
    if (typeof o.path === "string") return `${o.path}:`;
    return `${String(o.host ?? "localhost")}:${String(o.port ?? "")}`;
  }
  if (typeof first === "number" || (typeof first === "string" && /^\d+$/.test(first))) {
    const host = typeof args[1] === "string" ? args[1] : "localhost";
    return `${host}:${String(first)}`;
  }
  return `${String(first)}:`;
}

net.Socket.prototype.connect = function patchedConnect(
  ...args: unknown[]
): never {
  const description = `socket connect attempted: ${describeConnectTarget(args)}`;
  recordAttempt(description);
  throw new Error(description);
} as unknown as typeof net.Socket.prototype.connect;

afterEach(() => {
  try {
    assertNoAttempts();
  } finally {
    resetAttempts();
  }
});
