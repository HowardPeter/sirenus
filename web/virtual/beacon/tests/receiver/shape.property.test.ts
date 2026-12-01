import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReceiver, type ChannelLike } from "../../src/receiver";
import helloExample from "../support/hello-message.json";
import stateExample from "../support/state-message.json";

type Listener = (event: { data: unknown }) => void;

function fakeChannel() {
  const listeners = new Set<Listener>();
  const channel: ChannelLike = {
    postMessage: () => {},
    addEventListener: (_t, l) => void listeners.add(l),
    removeEventListener: (_t, l) => void listeners.delete(l),
    close: () => {},
  };
  return { channel, deliver: (data: unknown) => listeners.forEach((l) => l({ data })) };
}

const BASE_SENT_AT = 1000;
const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Independent oracle: the State_Message shape from design "Data Models", exact keys only. */
function expectedState(v: unknown): string | number | undefined {
  if (!isObj(v) || v.kind !== "light-state") return undefined;
  if (typeof v.sentAt !== "number" || !Number.isFinite(v.sentAt) || v.sentAt <= BASE_SENT_AT) return undefined;
  const keys = Object.keys(v).sort().join(",");
  if ((v.state === "no-data" || v.state === "offline") && keys === "kind,sentAt,state") return v.state;
  if (v.state === "level" && keys === "kind,level,sentAt,state" && [0, 1, 2, 3].includes(v.level as number)) {
    return v.level as number;
  }
  return undefined;
}

const sentAt = fc.oneof(
  fc.integer({ min: BASE_SENT_AT + 1, max: 2_000_000_000_000 }),
  fc.constantFrom(0, -1, BASE_SENT_AT, Number.NaN, Infinity, "5", null),
);

// Valid messages and near-misses, so both sides of the shape boundary are hit.
const nearMiss = fc.record(
  {
    kind: fc.constantFrom("light-state", "hello", "Light-State", "", 1, null),
    state: fc.constantFrom("level", "no-data", "offline", "LEVEL", "online", "", 2, null),
    level: fc.oneof(fc.constantFrom(0, 1, 2, 3), fc.constantFrom(-1, 4, 1.5, "2", null, Number.NaN)),
    sentAt,
    extra: fc.anything(),
  },
  { requiredKeys: [] },
);

const messages = fc.oneof(
  fc.anything(),
  fc.constantFrom(helloExample, stateExample),
  nearMiss,
  fc.record({ kind: fc.constant("light-state"), state: fc.constant("level"), level: fc.constantFrom(0, 1, 2, 3), sentAt }),
  fc.record({ kind: fc.constant("light-state"), state: fc.constantFrom("no-data", "offline"), sentAt }),
);

describe("Receiver shape filtering", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  // Feature: virtual-light, Property 4
  // Validates: Requirements 6.3
  it("Feature: virtual-light, Property 4: applies a value only if it matches a State_Message exactly", () => {
    fc.assert(
      fc.property(fc.array(messages, { minLength: 1, maxLength: 8 }), (values) => {
        const { channel, deliver } = fakeChannel();
        const receiver = createReceiver({ channel, now: () => Date.now() });
        receiver.start();
        deliver({ kind: "light-state", state: "level", level: 1, sentAt: BASE_SENT_AT });
        expect(receiver.getSnapshot().state).toBe(1);

        let last: string | number = 1;
        let lastSentAt = BASE_SENT_AT;
        for (const value of values) {
          const before = receiver.getSnapshot();
          deliver(value);
          const want = expectedState(value);
          const newer = isObj(value) && typeof value.sentAt === "number" && value.sentAt > lastSentAt;
          if (want !== undefined && newer) {
            last = want;
            lastSentAt = (value as { sentAt: number }).sentAt;
            expect(receiver.getSnapshot().state).toBe(want);
          } else {
            expect(receiver.getSnapshot()).toBe(before); // unchanged, same snapshot object
            expect(receiver.getSnapshot().state).toBe(last);
          }
        }
        receiver.stop();
      }),
      { numRuns: 200 },
    );
  });

  it("ignores the Hello example and accepts the State_Message example", () => {
    const { channel, deliver } = fakeChannel();
    const receiver = createReceiver({ channel });
    receiver.start();
    deliver(helloExample);
    expect(receiver.getSnapshot().state).toBe("no-data");
    deliver(stateExample);
    expect(receiver.getSnapshot().state).toBe(2);
    receiver.stop();
  });
});
