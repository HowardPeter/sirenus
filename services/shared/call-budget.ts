// Retry policy and 5 s deadline for the real call step.
// Spec: voice-operator design "Retry policy and time budget" (3.2, 7.5).

/** Clock the policy runs on. Tests inject a fake; `systemClock` is the real one. */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) =>
    new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    }),
};

export const DEADLINE_MS = 5000;
export const MAX_ATTEMPTS = 3;
export const ATTEMPT_CAP_MS = 2000;
export const MIN_ATTEMPT_MS = 1000;
/** Pause before attempt 2 and attempt 3. Fixed, no jitter. */
export const PAUSES_MS: readonly number[] = [200, 600];

export const DEADLINE_EXCEEDED = "DeadlineExceeded";

/** SDK error names that a retry can fix. Everything else is final at once. */
const TRANSIENT_NAMES: ReadonlySet<string> = new Set([
  "ThrottlingException",
  "Throttling",
  "ThrottledException",
  "TooManyRequestsException",
  "RequestThrottled",
  "ServiceUnavailable",
  "ServiceUnavailableException",
  "InternalServiceException",
  "InternalServiceError",
  "InternalServerError",
  "InternalFailure",
  "RequestTimeout",
  "RequestTimeoutException",
  "TimeoutError",
]);

export function isTransientError(err: unknown): boolean {
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return typeof name === "string" && TRANSIENT_NAMES.has(name);
}

/** Raised when the budget runs out. `name` is the `errorCode` for the failed start. */
export class DeadlineExceededError extends Error {
  constructor() {
    super("call budget exhausted");
    this.name = DEADLINE_EXCEEDED;
  }
}

/** Raised for an attempt that did not answer in time. Counts as a transient timeout. */
class AttemptTimeoutError extends Error {
  constructor() {
    super("attempt timed out");
    this.name = "TimeoutError";
  }
}

export interface Budget {
  /** Milliseconds left, never below 0. */
  remaining(): number;
  /** Runs `op` under the retry policy. Each attempt is told its time cap. */
  run<T>(op: (attemptTimeoutMs: number) => Promise<T>): Promise<T>;
}

/** Starts the deadline now. Create it at the start of the step, before the SSM read. */
export function startBudget(clock: Clock = systemClock, totalMs: number = DEADLINE_MS): Budget {
  const end = clock.now() + totalMs;
  const remaining = () => Math.max(0, end - clock.now());

  async function attempt<T>(op: (ms: number) => Promise<T>, capMs: number): Promise<T> {
    const timeout = clock.sleep(capMs).then((): never => {
      throw new AttemptTimeoutError();
    });
    // The loser of the race must not surface as an unhandled rejection.
    timeout.catch(() => undefined);
    const work = op(capMs);
    work.catch(() => undefined);
    return Promise.race([work, timeout]);
  }

  async function run<T>(op: (attemptTimeoutMs: number) => Promise<T>): Promise<T> {
    for (let n = 1; n <= MAX_ATTEMPTS; n++) {
      if (n > 1) {
        const pause = PAUSES_MS[n - 2] ?? 0; // n is 2..MAX_ATTEMPTS, so the index is always defined
        if (remaining() <= pause) throw new DeadlineExceededError();
        await clock.sleep(pause);
      }
      const left = remaining();
      if (left < MIN_ATTEMPT_MS) throw new DeadlineExceededError();
      try {
        return await attempt(op, Math.min(left, ATTEMPT_CAP_MS));
      } catch (err) {
        if (!isTransientError(err) || n === MAX_ATTEMPTS) throw err;
      }
    }
    throw new DeadlineExceededError(); // unreachable
  }

  return { remaining, run };
}
