// Feature: virtual-phone, Property 5: the 8 s key wait is armed only after audio ends or fails,
// and never runs while audio plays.
// **Validates: Requirements 4.8, 4.9, 11.1, 11.2, 11.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  initialState,
  reduce,
  TIMER_MS,
  type PhoneCommand,
  type PhoneEvent,
  type PhoneState,
  type TimerName,
} from "../../src/phone-machine";

type Action =
  | { readonly t: "key"; readonly key: string }
  | { readonly t: "audio-ended" }
  | { readonly t: "audio-error" }
  | { readonly t: "audio-reply"; readonly ok: boolean }
  | { readonly t: "hangup" }
  | { readonly t: "wait"; readonly ms: number };

const actionArb: fc.Arbitrary<Action> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom("1", "9", "5", "0").map((key) => ({ t: "key", key }) as Action) },
  { weight: 4, arbitrary: fc.constant<Action>({ t: "audio-ended" }) },
  { weight: 2, arbitrary: fc.constant<Action>({ t: "audio-error" }) },
  { weight: 3, arbitrary: fc.boolean().map((ok) => ({ t: "audio-reply", ok }) as Action) },
  { weight: 1, arbitrary: fc.constant<Action>({ t: "hangup" }) },
  {
    weight: 4,
    arbitrary: fc
      .oneof(fc.integer({ min: 0, max: 12000 }), fc.constantFrom(7999, 8000, 9999, 10000))
      .map((ms) => ({ t: "wait", ms }) as Action),
  },
);

/** Runs the reducer against a fake clock that owns the timers the commands arm and clear. */
class Harness {
  state: PhoneState = initialState;
  now = 0;
  /** Armed timers: name -> due time. */
  readonly timers = new Map<TimerName, number>();
  /** Time each key-wait was armed, to check the 8 s length. */
  keyWaitArmedAt: number | undefined;

  dispatch(event: PhoneEvent): void {
    const before = this.state;
    const step = reduce(before, event);
    this.state = step.state;
    for (const c of step.commands) this.apply(c);
    this.checkInvariants(event, before);
  }

  private apply(c: PhoneCommand): void {
    if (c.type === "arm") {
      expect(c.ms).toBe(TIMER_MS[c.timer]);
      this.timers.set(c.timer, this.now + c.ms);
      if (c.timer === "key-wait") this.keyWaitArmedAt = this.now;
    } else if (c.type === "clear") {
      this.timers.delete(c.timer);
      if (c.timer === "key-wait") this.keyWaitArmedAt = undefined;
    }
  }

  private checkInvariants(event: PhoneEvent, before: PhoneState): void {
    const s = this.state;
    if (this.timers.has("key-wait")) {
      // Armed only in a live call, after audio ended or failed (4.8, 4.9, 11.1, 11.5).
      expect(s.screen).toBe("in_call");
      expect(s.ackSent).toBe(false);
      expect(["ended", "failed"]).toContain(s.audio);
    }
    if (s.audio === "playing" || s.audio === "requesting") {
      expect(this.timers.has("key-wait")).toBe(false); // 11.2
    }
    if (event.type === "timer" && event.timer === "key-wait") {
      // Defensive: a key-wait tick during audio changes nothing (11.2).
      if (before.audio === "playing" || before.audio === "requesting") {
        expect(s).toBe(before);
      }
    }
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
      if (name === "key-wait") {
        // Fires exactly 8 s after it was armed, and only with audio over (4.8).
        expect(due - (this.keyWaitArmedAt ?? Number.NaN)).toBe(8000);
        expect(["ended", "failed"]).toContain(this.state.audio);
        this.keyWaitArmedAt = undefined;
        this.dispatch({ type: "timer", timer: "key-wait" });
        expect(this.state.screen).toBe("missed");
        expect(this.state.missedReason).toBe("no_key");
      } else {
        this.dispatch({ type: "timer", timer: name });
      }
    }
    this.now = target;
  }

  perform(a: Action): void {
    switch (a.t) {
      case "key":
        return this.dispatch({ type: "key", key: a.key });
      case "audio-ended":
        return this.dispatch({ type: "audio-ended" });
      case "audio-error":
        return this.dispatch({ type: "audio-error" });
      case "hangup":
        return this.dispatch({ type: "hangup" });
      case "wait":
        return this.advance(a.ms);
      case "audio-reply": {
        const requestId = this.state.audioRequestId ?? "none";
        const message = a.ok
          ? { kind: "audio-reply" as const, requestId, ok: true as const, bytes: new ArrayBuffer(1), mime: "audio/mpeg" }
          : { kind: "audio-reply" as const, requestId, ok: false as const };
        return this.dispatch({ type: "message", message });
      }
    }
  }
}

function answeredCall(): Harness {
  const h = new Harness();
  h.dispatch({
    type: "message",
    message: { kind: "call-event", type: "call_requested", incidentId: "inc-1", at: "t", tier: 1 },
  });
  h.dispatch({ type: "answer", now: 0 });
  return h;
}

describe("Property 5: the key wait", () => {
  it("Feature: virtual-phone, Property 5 - armed only after audio ends or fails, never during playback", () => {
    fc.assert(
      fc.property(fc.array(actionArb, { maxLength: 40 }), (actions) => {
        const h = answeredCall();
        for (const a of actions) h.perform(a);
      }),
      { numRuns: 300 },
    );
  });

  it("starts the 8 s wait when audio ends and not before (4.8, 11.1)", () => {
    const h = answeredCall();
    h.perform({ t: "audio-reply", ok: true });
    expect(h.timers.has("key-wait")).toBe(false);
    h.advance(9000);
    expect(h.state.screen).toBe("in_call");
    h.perform({ t: "audio-ended" });
    expect(h.timers.get("key-wait")).toBe(h.now + 8000);
  });

  it("starts the wait on audio failure and keeps the call open until it runs out (4.9, 11.5)", () => {
    const h = answeredCall();
    h.perform({ t: "audio-reply", ok: false });
    expect(h.timers.get("key-wait")).toBe(h.now + 8000);
    h.advance(7999);
    expect(h.state.screen).toBe("in_call");
    h.advance(1);
    expect(h.state.missedReason).toBe("no_key");
  });
});
