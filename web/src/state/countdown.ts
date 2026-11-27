// Pure ack countdown. See design "Levels, light and countdown" (13.4, 13.5).
// No clock reads: callers pass the browser time, so tests need no fake timers.

/** Offset in ms to add to the browser clock to get server time, from one reply's `serverTime`. */
export function serverOffsetMs(serverTime: number, browserNowMs: number): number {
  return serverTime - browserNowMs;
}

export interface CountdownInput {
  /** Tier_Wait of the tier of the latest `call_requested`, in seconds. */
  readonly waitSeconds: number;
  /** `at` of the latest `call_requested`, RFC 3339 or epoch ms. */
  readonly callAt: string | number;
  /** Offset from `serverOffsetMs` for the latest Read_API reply. */
  readonly offsetMs: number;
  /** Browser clock now, epoch ms. */
  readonly browserNowMs: number;
}

/** Wait minus time since the call on the corrected clock, never below zero. */
export function remainingSeconds(input: CountdownInput): number {
  const callMs = typeof input.callAt === "number" ? input.callAt : Date.parse(input.callAt);
  const elapsedSeconds = (input.browserNowMs + input.offsetMs - callMs) / 1000;
  const remaining = input.waitSeconds - elapsedSeconds;
  return Number.isFinite(remaining) ? Math.max(0, remaining) : 0;
}
