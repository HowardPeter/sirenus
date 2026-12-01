/** Channel port (spec virtual-light task 6.3). **Validates: Requirements 5.1, 5.2, 5.4, 6.1, 6.2, 6.5, 10.7** */
import { describe, expect, it, vi } from "vitest";
import {
  LIGHT_CHANNEL_NAME,
  createBroadcastChannelPort,
  type LightBroadcastChannel,
} from "../../src/light/broadcast-channel-port";
import stateExample from "./support/state-message.json";
import helloExample from "./support/hello-message.json";

function fakeChannel() {
  const listeners = new Set<(e: { data: unknown }) => void>();
  const posted: unknown[] = [];
  const names: string[] = [];
  const channel: LightBroadcastChannel = {
    postMessage: (m) => void posted.push(m),
    addEventListener: (_t, l) => void listeners.add(l),
    removeEventListener: (_t, l) => void listeners.delete(l),
    close: () => {},
  };
  const emit = (data: unknown) => listeners.forEach((l) => l({ data }));
  return { channel, posted, names, listeners, emit, factory: (n: string) => (names.push(n), channel) };
}

describe("createBroadcastChannelPort", () => {
  it("opens the sirenus-light channel", () => {
    const f = fakeChannel();
    createBroadcastChannelPort(f.factory);
    expect(f.names).toEqual([LIGHT_CHANNEL_NAME]);
    expect(LIGHT_CHANNEL_NAME).toBe("sirenus-light");
  });

  it("sends a level as state 'level' with level and the example's keys only", () => {
    const f = fakeChannel();
    createBroadcastChannelPort(f.factory).send({ state: 2, sentAt: stateExample.sentAt });
    expect(f.posted).toEqual([stateExample]);
  });

  it("level 0 keeps its level field; no-data and offline have none", () => {
    const f = fakeChannel();
    const port = createBroadcastChannelPort(f.factory);
    port.send({ state: 0, sentAt: 1 });
    port.send({ state: "no-data", sentAt: 2 });
    port.send({ state: "offline", sentAt: 3 });
    expect(f.posted).toEqual([
      { kind: "light-state", state: "level", level: 0, sentAt: 1 },
      { kind: "light-state", state: "no-data", sentAt: 2 },
      { kind: "light-state", state: "offline", sentAt: 3 },
    ]);
  });

  it("calls the listener only for kind hello, and stops after unsubscribe", () => {
    const f = fakeChannel();
    const listener = vi.fn();
    const off = createBroadcastChannelPort(f.factory).onHello(listener);
    f.emit(helloExample);
    expect(listener).toHaveBeenCalledTimes(1);
    for (const junk of [stateExample, null, "hello", 1, {}, { kind: "Hello" }]) f.emit(junk);
    expect(listener).toHaveBeenCalledTimes(1);
    off();
    f.emit(helloExample);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("sends a State_Message with the same keys and value types as the example (6.2)", () => {
    const f = fakeChannel();
    createBroadcastChannelPort(f.factory).send({ state: 3, sentAt: 5 });
    const sent = f.posted[0] as Record<string, unknown>;
    expect(Object.keys(sent).sort()).toEqual(Object.keys(stateExample).sort());
    for (const [k, v] of Object.entries(stateExample)) expect(typeof sent[k]).toBe(typeof v);
  });

  it("answers a Hello with the current state (5.4)", () => {
    const f = fakeChannel();
    const port = createBroadcastChannelPort(f.factory);
    const current = { state: 1 as const, sentAt: 42 };
    port.onHello(() => port.send(current));
    f.emit(helloExample);
    expect(f.posted).toEqual([{ kind: "light-state", state: "level", level: 1, sentAt: 42 }]);
  });
});
