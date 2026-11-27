import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { remainingSeconds, serverOffsetMs } from '../../src/state/countdown';

const BASE_MS = Date.parse('2026-11-20T00:00:00.000Z');

const wait = fc.integer({ min: 0, max: 600 });
const callMs = fc.integer({ min: BASE_MS, max: BASE_MS + 3_600_000 });
const offset = fc.integer({ min: -60_000, max: 60_000 });
const nowMs = fc.integer({ min: BASE_MS, max: BASE_MS + 7_200_000 });

describe('Property 16: countdown', () => {
  /**
   * **Validates: Requirements 13.4, 13.5**
   */
  it('is the wait minus elapsed corrected time, never below zero', () => {
    fc.assert(
      fc.property(wait, callMs, offset, nowMs, fc.boolean(), (waitSeconds, call, offsetMs, now, asIso) => {
        const result = remainingSeconds({
          waitSeconds,
          callAt: asIso ? new Date(call).toISOString() : call,
          offsetMs,
          browserNowMs: now,
        });
        const expected = Math.max(0, waitSeconds - (now + offsetMs - call) / 1000);
        expect(result).toBeGreaterThanOrEqual(0);
        expect(result).toBeCloseTo(expected, 6);
      }),
    );
  });

  /**
   * **Validates: Requirements 13.4**
   */
  it('uses the server clock: a skewed browser clock gives the same result as the server clock', () => {
    fc.assert(
      fc.property(wait, callMs, offset, nowMs, (waitSeconds, call, skew, serverNow) => {
        const browserNow = serverNow - skew;
        const offsetMs = serverOffsetMs(serverNow, browserNow);
        const corrected = remainingSeconds({ waitSeconds, callAt: call, offsetMs, browserNowMs: browserNow });
        const direct = remainingSeconds({ waitSeconds, callAt: call, offsetMs: 0, browserNowMs: serverNow });
        expect(corrected).toBeCloseTo(direct, 6);
      }),
    );
  });
});
