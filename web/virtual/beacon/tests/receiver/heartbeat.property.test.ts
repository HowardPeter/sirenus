// Feature: virtual-light, Property 6: Heartbeats never restart the clock
// Validates: Requirements 1.8, 5.2, 8.3, 8.5
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LEVEL2_SOUND_LIMIT_MS, LEVEL3_SOUND_LIMIT_MS } from "../../src/constants";
import type { DisplayState as PatternState } from "../../src/patterns";
import {
  OFFLINE_AFTER_MS,
  createReceiver,
  type ChannelLike,
  type DisplayState,
} from "../../src/receiver";
import { beepDurationMs, beepStartsMs } from "../../src/sound";

type Listener = (event: { data: unknown }) => void;

function fakeChannel() {
  const listeners = new Set<Listener>();
  const channel: ChannelLike = {
    postMessage: () => {},
    addEventListener: (_t, l) => void listeners.add(l),
    removeEventListener: (_t, l) => void listeners.delete(l),
    close: () => {},
  };
  const deliver = (data: unknown) => listeners.forEach((l) => l({ data }));
  return { channel, deliver };
}

function stateMessage(state: DisplayState, sentAt: number) {
  return typeof state === "number"
    ? { kind: "light-state", state: "level", level: state, sentAt }
    : { kind: "light-state", state, sentAt };
}

/** Receiver state to the sound/pattern state name. */
function toPatternState(state: DisplayState): PatternState {
  return typeof state === "number" ? (`level-${state}` as PatternState) : state;
}

/** True when a beep is sounding `elapsedMs` after the state began. */
function beepSounding(state: DisplayState, elapsedMs: number): boolean {
  return beepStartsMs(toPatternState(state)).some((s) => elapsedMs >= s && elapsedMs < s + beepDurationMs(toPatternState(state)));
}

const displayState: fc.Arbitrary<DisplayState> = fc.constantFrom<DisplayState>(
  0,
  1,
  2,
  3,
  "no-data",
  "offline",
);

// Gaps stay under the offline limit so only same-state heartbeats are in play.
const gaps = fc.array(fc.integer({ min: 1, max: OFFLINE_AFTER_MS - 1 }), { minLength: 1, maxLength: 40 });

afterEach(() => vi.useRealTimers());

describe("Feature: virtual-light, Property 6", () => {
  it("same-state messages never change stateStartedAt (1.8, 5.2)", () => {
    fc.assert(
      fc.property(displayState, fc.integer({ min: 1, max: 1_000_000 }), gaps, (state, start, deltas) => {
        vi.useFakeTimers();
        vi.setSystemTime(start);
        const { channel, deliver } = fakeChannel();
        const receiver = createReceiver({ channel });
        receiver.start();
        try {
          deliver(stateMessage(state, start));
          const first = receiver.getSnapshot();
          expect(first.state).toBe(state);
          expect(first.stateStartedAt).toBe(start);
          let sentAt = start;
          for (const d of deltas) {
            vi.advanceTimersByTime(d);
            sentAt += d;
            deliver(stateMessage(state, sentAt));
            expect(receiver.getSnapshot()).toBe(first);
          }
        } finally {
          receiver.stop();
          vi.useRealTimers();
        }
      }),
      { numRuns: 200 },
    );
  });

  it("level 3 heartbeats every 5 s for 90 s keep the clock and silence the sound after 60 s (8.3, 8.5)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 1_000_000 }), (start) => {
        vi.useFakeTimers();
        vi.setSystemTime(start);
        const { channel, deliver } = fakeChannel();
        const receiver = createReceiver({ channel });
        receiver.start();
        try {
          deliver(stateMessage(3, start));
          const startedAt = receiver.getSnapshot().stateStartedAt;
          expect(startedAt).toBe(start);
          for (let t = 5_000; t <= 90_000; t += 5_000) {
            vi.advanceTimersByTime(5_000);
            deliver(stateMessage(3, start + t));
            const snap = receiver.getSnapshot();
            expect(snap.state).toBe(3);
            expect(snap.stateStartedAt).toBe(startedAt);
            const elapsed = Date.now() - snap.stateStartedAt;
            if (elapsed >= LEVEL3_SOUND_LIMIT_MS) expect(beepSounding(snap.state, elapsed)).toBe(false);
          }
          expect(Date.now() - receiver.getSnapshot().stateStartedAt).toBe(90_000);
        } finally {
          receiver.stop();
          vi.useRealTimers();
        }
      }),
      { numRuns: 100 },
    );
  });

  it("for any heartbeat sequence the sound is off once the state is older than its limit (8.3, 8.5)", () => {
    const limits = { 2: LEVEL2_SOUND_LIMIT_MS, 3: LEVEL3_SOUND_LIMIT_MS } as const;
    fc.assert(
      fc.property(fc.constantFrom<2 | 3>(2, 3), fc.integer({ min: 1, max: 1_000_000 }), gaps, (level, start, deltas) => {
        vi.useFakeTimers();
        vi.setSystemTime(start);
        const { channel, deliver } = fakeChannel();
        const receiver = createReceiver({ channel });
        receiver.start();
        try {
          deliver(stateMessage(level, start));
          let sentAt = start;
          for (const d of deltas) {
            vi.advanceTimersByTime(d);
            sentAt += d;
            deliver(stateMessage(level, sentAt));
            const snap = receiver.getSnapshot();
            expect(snap.stateStartedAt).toBe(start);
            const elapsed = Date.now() - snap.stateStartedAt;
            if (elapsed >= limits[level]) expect(beepSounding(snap.state, elapsed)).toBe(false);
          }
        } finally {
          receiver.stop();
          vi.useRealTimers();
        }
      }),
      { numRuns: 100 },
    );
  });
});
