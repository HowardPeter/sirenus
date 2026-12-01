// Feature: virtual-phone, Property 10: a Waiting phone rings for a hello-reply Current_Call; other states ignore it.
// **Validates: Requirements 12.3, 12.4**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { CallInfo } from "../../src/messages";
import { type PhoneEvent, type TimerName, initialState, reduce } from "../../src/phone-machine";

const TIMERS: TimerName[] = ["hello", "link", "key-wait", "audio-wait", "ack-wait", "closed"];
const AT = "2026-11-20T10:00:00Z";

const call = (type: CallInfo["type"], incidentId: string, tier: 1 | 2): PhoneEvent => ({
  type: "message",
  message: { kind: "call-event", type, incidentId, at: AT, tier },
});

// Any event, weighted so runs reach Ringing, In_Call, Missed, Result and Closed as well as Waiting.
const anyEvent: fc.Arbitrary<PhoneEvent> = fc.oneof(
  { arbitrary: fc.constantFrom<PhoneEvent>({ type: "answer", now: 1000 }), weight: 3 },
  fc
    .tuple(
      fc.constantFrom<CallInfo["type"]>("call_requested", "acked", "escalated", "unacknowledged", "closed"),
      fc.constantFrom("inc-a", "inc-b"),
      fc.constantFrom<1 | 2>(1, 2),
    )
    .map(([type, id, tier]) => call(type, id, tier)),
  fc.constantFrom(...TIMERS).map((timer): PhoneEvent => ({ type: "timer", timer })),
  fc.constantFrom("1", "9").map((key): PhoneEvent => ({ type: "key", key })),
  fc.constantFrom<PhoneEvent>(
    { type: "decline" },
    { type: "hangup" },
    { type: "audio-ended" },
    { type: "audio-error" },
    { type: "message", message: { kind: "heartbeat" } },
  ),
);

const currentCall: fc.Arbitrary<CallInfo> = fc.record(
  {
    type: fc.constant<CallInfo["type"]>("call_requested"),
    incidentId: fc.constantFrom("inc-a", "inc-b", "inc-c"),
    at: fc.constant(AT),
    tier: fc.constantFrom<1 | 2>(1, 2),
    name: fc.constantFrom("Ada", "Bo"),
    role: fc.constantFrom("primary", "secondary"),
  },
  { requiredKeys: ["type", "incidentId", "at"] },
);

const RING_COMMANDS = ["play-ring", "stop-ring", "play-audio", "replay-audio", "stop-audio", "post"];

describe("Feature: virtual-phone, Property 10: joining a call in progress", () => {
  it("a Waiting phone rings for a Current_Call; any other state ignores it", () => {
    fc.assert(
      fc.property(fc.array(anyEvent, { maxLength: 30 }), currentCall, (events, c) => {
        let state = initialState;
        for (const event of events) state = reduce(state, event).state;
        const step = reduce(state, { type: "message", message: { kind: "hello-reply", call: c } });
        if (state.screen === "waiting") {
          expect(step.state.screen).toBe("ringing");
          expect(step.state.incidentId).toBe(c.incidentId);
          expect(step.state.tier).toBe(c.tier ?? 1);
          expect(step.commands).toContainEqual({ type: "play-ring" });
        } else {
          if (state.screen === "ringing") return; // covered by the Ringing tests below
          // Ignored: only the link watchdog may change.
          expect(step.state).toEqual({ ...state, linkLost: false });
          expect(step.commands.filter((x) => RING_COMMANDS.includes(x.type))).toEqual([]);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("a hello-reply with no Current_Call never rings", () => {
    fc.assert(
      fc.property(fc.array(anyEvent, { maxLength: 30 }), (events) => {
        let state = initialState;
        for (const event of events) state = reduce(state, event).state;
        const step = reduce(state, { type: "message", message: { kind: "hello-reply" } });
        expect(step.commands.filter((x) => x.type === "play-ring")).toEqual([]);
        if (state.screen !== "ringing") {
          expect(step.state).toEqual({ ...state, linkLost: false });
          expect(step.commands.filter((x) => RING_COMMANDS.includes(x.type))).toEqual([]);
        }
      }),
      { numRuns: 200 },
    );
  });
});

const reply = (call?: CallInfo): PhoneEvent => ({
  type: "message",
  message: call ? { kind: "hello-reply", call } : { kind: "hello-reply" },
});
const info = (type: CallInfo["type"], incidentId: string, tier: 1 | 2): CallInfo => ({
  type,
  incidentId,
  at: AT,
  tier,
});
const ringing = (incidentId: string, tier: 1 | 2) =>
  reduce(initialState, reply(info("call_requested", incidentId, tier))).state;

describe("Feature: virtual-phone, Ringing phone and hello-reply", () => {
  it("no Current_Call ends the ring and goes to Missed", () => {
    const step = reduce(ringing("inc-a", 1), reply());
    expect(step.state.screen).toBe("missed");
    expect(step.commands).toContainEqual({ type: "stop-ring" });
  });

  it("an ended call of the same Incident and Tier goes to Missed", () => {
    for (const type of ["acked", "escalated", "unacknowledged", "closed"] as const) {
      const step = reduce(ringing("inc-a", 1), reply(info(type, "inc-a", 1)));
      expect(step.state.screen).toBe("missed");
      expect(step.commands).toContainEqual({ type: "stop-ring" });
    }
  });

  it("a matching hello-reply changes nothing", () => {
    const s = ringing("inc-a", 1);
    const step = reduce(s, reply(info("call_requested", "inc-a", 1)));
    expect(step.state).toEqual(s);
    expect(step.commands.filter((x) => RING_COMMANDS.includes(x.type))).toEqual([]);
  });

  it("another Incident ends the ring and rings the new call", () => {
    const step = reduce(ringing("inc-a", 1), reply(info("call_requested", "inc-b", 2)));
    expect(step.state.screen).toBe("ringing");
    expect(step.state.incidentId).toBe("inc-b");
    expect(step.state.tier).toBe(2);
    expect(step.state.ringedTiers).toEqual([2]);
    const types = step.commands.map((x) => x.type);
    expect(types.indexOf("stop-ring")).toBeGreaterThanOrEqual(0);
    expect(types.indexOf("stop-ring")).toBeLessThan(types.indexOf("play-ring"));
  });

  it("the same Incident with a new Tier rings that Tier", () => {
    const step = reduce(ringing("inc-a", 1), reply(info("call_requested", "inc-a", 2)));
    expect(step.state.screen).toBe("ringing");
    expect(step.state.tier).toBe(2);
    expect(step.state.ringedTiers).toEqual([1, 2]);
    expect(step.commands).toContainEqual({ type: "play-ring" });
  });

  it("a Tier that already rang, or an ended call of another Incident, goes to Missed", () => {
    const s = reduce(ringing("inc-a", 1), reply(info("call_requested", "inc-a", 2))).state;
    expect(reduce(s, reply(info("call_requested", "inc-a", 1))).state.screen).toBe("missed");
    expect(reduce(ringing("inc-a", 1), reply(info("acked", "inc-b", 1))).state.screen).toBe("missed");
  });
});
