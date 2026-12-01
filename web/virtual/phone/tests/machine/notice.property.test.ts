// Feature: virtual-phone, Property 9: the offline notice shows only while Waiting, and any
// relay message clears it.
// **Validates: Requirements 7.3, 7.4, 7.5, 7.8**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  initialState,
  reduce,
  showNotice,
  TIMER_MS,
  type PhoneCommand,
  type PhoneEvent,
  type PhoneState,
  type TimerName,
} from "../../src/phone-machine";
import type { CallEventType, RelayToPhoneMessage } from "../../src/messages";

const HELLO_MS = TIMER_MS.hello; // 7.3
const LINK_MS = TIMER_MS.link; // 7.4

const callEvent = (type: CallEventType, tier: 1 | 2 = 1): RelayToPhoneMessage => ({
  kind: "call-event",
  type,
  incidentId: "inc-1",
  at: "2026-11-30T10:00:00Z",
  tier,
});

type Action =
  | { readonly t: "wait"; readonly ms: number }
  | { readonly t: "relay"; readonly message: RelayToPhoneMessage }
  | { readonly t: "user"; readonly event: PhoneEvent };

const relayArb: fc.Arbitrary<RelayToPhoneMessage> = fc.oneof(
  fc.constant<RelayToPhoneMessage>({ kind: "heartbeat" }),
  fc.constant<RelayToPhoneMessage>({ kind: "hello-reply" }),
  fc.constant<RelayToPhoneMessage>({
    kind: "hello-reply",
    call: { type: "call_requested", incidentId: "inc-1", at: "2026-11-30T10:00:00Z", tier: 1 },
  }),
  fc.constantFrom<CallEventType>("call_requested", "acked", "escalated", "unacknowledged", "closed").chain(
    (type) => fc.constantFrom<1 | 2>(1, 2).map((tier) => callEvent(type, tier)),
  ),
  fc.constant<RelayToPhoneMessage>({ kind: "ack-result", requestId: "k0", result: "acked" }),
  fc.constant<RelayToPhoneMessage>({ kind: "audio-reply", requestId: "a0", ok: false }),
);

const userArb: fc.Arbitrary<PhoneEvent> = fc.oneof(
  fc.constant<PhoneEvent>({ type: "answer", now: 0 }),
  fc.constant<PhoneEvent>({ type: "decline" }),
  fc.constant<PhoneEvent>({ type: "hangup" }),
  fc.constantFrom("1", "9", "5").map((key): PhoneEvent => ({ type: "key", key })),
  fc.constant<PhoneEvent>({ type: "audio-ended" }),
);

const actionArb: fc.Arbitrary<Action> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc
      .oneof(
        fc.integer({ min: 0, max: 20000 }),
        fc.constantFrom(HELLO_MS - 1, HELLO_MS, LINK_MS - 1, LINK_MS),
      )
      .map((ms): Action => ({ t: "wait", ms })),
  },
  { weight: 3, arbitrary: relayArb.map((message): Action => ({ t: "relay", message })) },
  { weight: 3, arbitrary: userArb.map((event): Action => ({ t: "user", event })) },
);

/** Runs the reducer against a fake clock that owns the timers the commands arm and clear. */
class Harness {
  state: PhoneState = initialState;
  now = 0;
  readonly timers = new Map<TimerName, number>();
  /** Model: time of the last relay message (page load counts as time 0), and whether one came. */
  lastSignalAt = 0;
  heardRelay = false;

  constructor() {
    this.dispatch({ type: "load" });
  }

  dispatch(event: PhoneEvent): void {
    const before = this.state;
    const step = reduce(before, event);
    this.state = step.state;
    for (const c of step.commands) this.apply(c);

    if (event.type === "message") {
      this.lastSignalAt = this.now;
      this.heardRelay = true;
      // Any relay message clears the notice, in every state (7.5).
      expect(this.state.linkLost).toBe(false);
      expect(showNotice(this.state)).toBe(false);
      // After a gap the phone asks again, except when the message is itself a hello-reply (7.5).
      const asked = step.commands.some((c) => c.type === "post" && c.message.kind === "hello");
      expect(asked).toBe(before.linkLost && event.message.kind !== "hello-reply");
    }
    this.check();
  }

  private apply(c: PhoneCommand): void {
    if (c.type === "arm") {
      expect(c.ms).toBe(TIMER_MS[c.timer]);
      this.timers.set(c.timer, this.now + c.ms);
    } else if (c.type === "clear") {
      this.timers.delete(c.timer);
    }
  }

  private check(): void {
    const s = this.state;
    // Shown only while Waiting and offline (7.8).
    expect(showNotice(s)).toBe(s.screen === "waiting" && s.linkLost);
    if (s.screen !== "waiting") expect(showNotice(s)).toBe(false);
    // Offline exactly when the silence reached 5 s before any message, or 15 s after one
    // (7.3, 7.4), and the state is remembered in every screen.
    const limit = this.heardRelay ? LINK_MS : HELLO_MS;
    expect(s.linkLost).toBe(this.now - this.lastSignalAt >= limit);
  }

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      let next: [TimerName, number] | undefined;
      for (const [name, due] of this.timers) {
        if (due <= target && (next === undefined || due < next[1])) next = [name, due];
      }
      if (next === undefined) break;
      const [name, due] = next;
      this.now = due;
      this.timers.delete(name);
      this.dispatch({ type: "timer", timer: name });
    }
    this.now = target;
    this.check();
  }

  perform(a: Action): void {
    if (a.t === "wait") this.advance(a.ms);
    else if (a.t === "relay") this.dispatch({ type: "message", message: a.message });
    else this.dispatch(a.event);
  }
}

describe("Property 9: the offline notice", () => {
  it("Feature: virtual-phone, Property 9 - shown only while Waiting; any relay message clears it", () => {
    fc.assert(
      fc.property(fc.array(actionArb, { maxLength: 40 }), (actions) => {
        const h = new Harness();
        for (const a of actions) h.perform(a);
      }),
      { numRuns: 300 },
    );
  });

  it("shows the notice 5 s after load with no relay message (7.3)", () => {
    const h = new Harness();
    h.advance(HELLO_MS - 1);
    expect(showNotice(h.state)).toBe(false);
    h.advance(1);
    expect(showNotice(h.state)).toBe(true);
  });

  it("shows the notice after 15 s of silence and a heartbeat clears it (7.4, 7.5)", () => {
    const h = new Harness();
    h.perform({ t: "relay", message: { kind: "heartbeat" } });
    h.advance(LINK_MS - 1);
    expect(showNotice(h.state)).toBe(false);
    h.advance(1);
    expect(showNotice(h.state)).toBe(true);
    h.perform({ t: "relay", message: { kind: "heartbeat" } });
    expect(showNotice(h.state)).toBe(false);
  });

  it("remembers the lost link during a call but does not show the notice (7.8)", () => {
    const h = new Harness();
    h.perform({ t: "relay", message: callEvent("call_requested") });
    h.advance(LINK_MS);
    expect(h.state.screen).toBe("ringing");
    expect(h.state.linkLost).toBe(true);
    expect(showNotice(h.state)).toBe(false);
  });
});
