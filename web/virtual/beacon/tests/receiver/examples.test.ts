import { describe, expect, it } from "vitest";
import { createReceiver, parseStateMessage, type ChannelLike } from "../../src/receiver";
import helloExample from "../support/hello-message.json";
import stateExample from "../support/state-message.json";

type Listener = (event: { data: unknown }) => void;

function fakeChannel() {
  const listeners = new Set<Listener>();
  const posted: unknown[] = [];
  const channel: ChannelLike = {
    postMessage: (m) => void posted.push(m),
    addEventListener: (_t, l) => void listeners.add(l),
    removeEventListener: (_t, l) => void listeners.delete(l),
    close: () => {},
  };
  return { channel, posted, deliver: (data: unknown) => listeners.forEach((l) => l({ data })) };
}

describe("example files", () => {
  it("the state example parses as an accepted State_Message (6.1)", () => {
    expect(parseStateMessage(stateExample)).toEqual({ state: 2, sentAt: stateExample.sentAt });
  });

  it("the hello example is not a State_Message", () => {
    expect(parseStateMessage(helloExample)).toBeUndefined();
  });

  it("a Hello equal to the example is posted on start (5.3)", () => {
    const { channel, posted } = fakeChannel();
    createReceiver({ channel }).start();
    expect(posted).toEqual([helloExample]);
  });

  it("the state example is applied by the receiver", () => {
    const { channel, deliver } = fakeChannel();
    const receiver = createReceiver({ channel, now: () => 5 });
    receiver.start();
    deliver(stateExample);
    expect(receiver.getSnapshot()).toEqual({ state: 2, stateStartedAt: 5 });
    receiver.stop();
  });

  it("messages carry no incident data (6.2)", () => {
    const allowed = ["kind", "state", "level", "sentAt"];
    expect(Object.keys(stateExample).every((k) => allowed.includes(k))).toBe(true);
    expect(Object.keys(helloExample)).toEqual(["kind"]);
    // An extra incident field makes the receiver reject the message.
    expect(parseStateMessage({ ...stateExample, incidentId: "inc-1" })).toBeUndefined();
    expect(parseStateMessage({ ...stateExample, summary: "x" })).toBeUndefined();
  });
});
