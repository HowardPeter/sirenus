// Feature: virtual-light, Property 5: Newest message wins, silence means offline
// Validates: Requirements 5.5, 5.6, 5.7, 5.8
import fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  OFFLINE_AFTER_MS,
  createReceiver,
  type ChannelLike,
  type DisplayState,
} from "../../src/receiver";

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

/** Wire form of a Display_State as a State_Message (design "Light_Channel message shapes"). */
function stateMessage(state: DisplayState, sentAt: number) {
  return typeof state === "number"
    ? { kind: "light-state", state: "level", level: state, sentAt }
    : { kind: "light-state", state, sentAt };
}

const displayState: fc.Arbitrary<DisplayState> = fc.constantFrom<DisplayState>(
  0,
  1,
  2,
  3,
  "no-data",
  "offline",
);

const RUNS = { numRuns: 200 };

function withReceiver(body: (r: ReturnType<typeof createReceiver>, deliver: (d: unknown) => void) => void) {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  const { channel, deliver } = fakeChannel();
  const receiver = createReceiver({ channel });
  receiver.start();
  try {
    body(receiver, deliver);
  } finally {
    receiver.stop();
    vi.useRealTimers();
  }
}

afterEach(() => vi.useRealTimers());

describe("Feature: virtual-light, Property 5", () => {
  it("applies the state of the greatest sentAt for every arrival order (5.8)", () => {
    const messages = fc.uniqueArray(fc.record({ state: displayState, sentAt: fc.integer({ min: 0, max: 1_000_000 }) }), {
      selector: (m) => m.sentAt,
      minLength: 1,
      maxLength: 8,
    });
    const shuffled = messages.chain((all) =>
      fc.tuple(
        fc.constant(all),
        fc.shuffledSubarray(all, { minLength: all.length, maxLength: all.length }),
      ),
    );
    fc.assert(
      fc.property(shuffled, ([all, order]) => {
        withReceiver((receiver, deliver) => {
          for (const m of order) deliver(stateMessage(m.state, m.sentAt));
          const newest = all.reduce((a, b) => (b.sentAt > a.sentAt ? b : a));
          expect(receiver.getSnapshot().state).toBe(newest.state);
        });
      }),
      RUNS,
    );
  });

  it("shows no-data and runs no timer before the first accepted message (4.5, 5.6)", () => {
    const junk = fc.oneof(
      fc.constant({ kind: "hello" }),
      fc.constant({ kind: "light-state", state: "bogus", sentAt: 1 }),
      fc.anything(),
    );
    fc.assert(
      fc.property(fc.array(junk, { maxLength: 5 }), fc.integer({ min: 0, max: 10 * OFFLINE_AFTER_MS }), (rejected, wait) => {
        withReceiver((receiver, deliver) => {
          expect(vi.getTimerCount()).toBe(0);
          for (const d of rejected) deliver(d);
          vi.advanceTimersByTime(wait);
          expect(receiver.getSnapshot().state).toBe("no-data");
          expect(vi.getTimerCount()).toBe(0);
        });
      }),
      RUNS,
    );
  });

  it("shows offline after 15 s of silence until the next accepted message (5.5, 5.6, 5.7)", () => {
    type Op =
      | { kind: "msg"; state: DisplayState; sentAt: number }
      | { kind: "wait"; ms: number };
    const op: fc.Arbitrary<Op> = fc.oneof(
      fc.record({ kind: fc.constant("msg" as const), state: displayState, sentAt: fc.integer({ min: 0, max: 20 }) }),
      fc.record({
        kind: fc.constant("wait" as const),
        ms: fc.oneof(
          fc.integer({ min: 0, max: 20_000 }),
          fc.constantFrom(OFFLINE_AFTER_MS - 1, OFFLINE_AFTER_MS, OFFLINE_AFTER_MS + 1),
        ),
      }),
    );
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 25 }), (ops) => {
        withReceiver((receiver, deliver) => {
          // Model: applied sentAt, shown state, ms since the last accepted message.
          let appliedSentAt: number | undefined;
          let silent = false;
          let shown: DisplayState = "no-data";
          let sinceAccepted = 0;
          for (const o of ops) {
            if (o.kind === "msg") {
              deliver(stateMessage(o.state, o.sentAt));
              if (appliedSentAt === undefined || silent || o.sentAt > appliedSentAt) {
                appliedSentAt = o.sentAt;
                silent = false;
                shown = o.state;
                sinceAccepted = 0;
              }
            } else {
              vi.advanceTimersByTime(o.ms);
              if (appliedSentAt !== undefined) {
                sinceAccepted += o.ms;
                if (sinceAccepted >= OFFLINE_AFTER_MS) {
                  silent = true;
                  shown = "offline";
                }
              }
            }
            expect(receiver.getSnapshot().state).toBe(shown);
            if (appliedSentAt === undefined) expect(vi.getTimerCount()).toBe(0);
          }
        });
      }),
      RUNS,
    );
  });
});
