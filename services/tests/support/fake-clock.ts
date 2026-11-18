// Fake clock for the retry budget (voice-operator 3.2, 7.5). Time moves only when a test or a
// fake dependency calls `advance`, or when `settle` jumps to the next pending `sleep`, so a 5 s
// deadline runs in zero real time.

export interface FakeClock {
  /** Current fake time in milliseconds. */
  now(): number;
  /** Moves time forward and wakes every sleeper that is due. Non-positive values are ignored. */
  advance(ms: number): void;
  /**
   * Pending until fake time reaches now + `ms`; matches the `sleep` option used across `services/`.
   * A non-positive `ms` resolves at once. A sleeper that loses a race stays pending, as a real timer would.
   */
  sleep(ms: number): Promise<void>;
  /** Every `sleep` duration in call order. */
  readonly sleeps: readonly number[];
  /** Number of sleepers not yet woken. */
  pending(): number;
  /**
   * Drives `promise` to its end: lets queued work run, then jumps to the earliest sleeper, until the
   * promise settles. Resolves with the outcome and the fake time at which it settled.
   * Throws if the promise is still pending with nobody sleeping.
   */
  settle<T>(promise: Promise<T>): Promise<Settled<T>>;
}

export type Settled<T> =
  | { readonly ok: true; readonly value: T; readonly at: number }
  | { readonly ok: false; readonly error: unknown; readonly at: number };

interface Sleeper {
  readonly at: number;
  readonly wake: () => void;
}

const flush = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

export function createFakeClock(startMs = 0): FakeClock {
  let current = startMs;
  const sleeps: number[] = [];
  let sleepers: Sleeper[] = [];

  const advance = (ms: number): void => {
    if (ms > 0) current += ms;
    const due = sleepers.filter((s) => s.at <= current);
    sleepers = sleepers.filter((s) => s.at > current);
    for (const s of due) s.wake(); // registration order, so equal wake times keep their order
  };

  return {
    now: () => current,
    advance,
    sleep(ms: number) {
      sleeps.push(ms);
      if (!(ms > 0)) return Promise.resolve();
      return new Promise<void>((resolve) => {
        sleepers.push({ at: current + ms, wake: resolve });
      });
    },
    sleeps,
    pending: () => sleepers.length,
    async settle<T>(promise: Promise<T>): Promise<Settled<T>> {
      let outcome: Settled<T> | undefined;
      promise.then(
        (value) => void (outcome = { ok: true, value, at: current }),
        (error: unknown) => void (outcome = { ok: false, error, at: current }),
      );
      for (;;) {
        await flush();
        if (outcome) return outcome;
        const next = sleepers.reduce<number | undefined>(
          (min, s) => (min === undefined || s.at < min ? s.at : min),
          undefined,
        );
        if (next === undefined) throw new Error("fake clock: promise pending and nothing is sleeping");
        advance(next - current);
      }
    },
  };
}
