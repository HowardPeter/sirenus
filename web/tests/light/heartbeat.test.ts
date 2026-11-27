import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HEARTBEAT_INTERVAL_MS,
  createLightSender,
  type HeartbeatWorker,
} from "../../src/light/light-sender";
import { HEARTBEAT_TICK, type HeartbeatCommand } from "../../src/light/heartbeat-protocol";
import { createFakeLightChannel } from "../support/fake-light-ports";

/** Fake Worker: records commands and lets the test deliver ticks. It owns no timer. */
function createFakeWorker() {
  const commands: HeartbeatCommand[] = [];
  const listeners: Array<(event: { data: unknown }) => void> = [];
  let terminated = false;
  const worker: HeartbeatWorker = {
    postMessage: (c) => {
      commands.push(c);
    },
    addEventListener: (_type, l) => {
      listeners.push(l);
    },
    terminate: () => {
      terminated = true;
    },
  };
  return {
    worker,
    commands,
    isTerminated: () => terminated,
    tick: (data: unknown = HEARTBEAT_TICK) => listeners.forEach((l) => l({ data })),
  };
}

describe("heartbeat with a fake Worker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("starts the Worker with the fixed 5 s interval (20.2)", () => {
    const fake = createFakeWorker();
    const sender = createLightSender({ channel: createFakeLightChannel(), createWorker: () => fake.worker });
    sender.start();
    expect(HEARTBEAT_INTERVAL_MS).toBe(5000);
    expect(fake.commands).toEqual([{ type: "start", intervalMs: 5000 }]);
  });

  it("sends one State_Message per Worker tick with the current state and sentAt (20.2, 20.9)", () => {
    const fake = createFakeWorker();
    const channel = createFakeLightChannel();
    let clock = 1000;
    const sender = createLightSender({
      channel,
      createWorker: () => fake.worker,
      now: () => clock,
    });
    sender.start();
    sender.setState(2);
    channel.sent.length = 0;

    for (let i = 1; i <= 3; i++) {
      clock += 5000;
      fake.tick();
      expect(channel.sent).toHaveLength(i);
    }
    expect(channel.sent.map((m) => m.sentAt)).toEqual([6000, 11000, 16000]);
    expect(channel.sent.every((m) => m.state === 2)).toBe(true);
  });

  it("ignores Worker messages that are not ticks", () => {
    const fake = createFakeWorker();
    const channel = createFakeLightChannel();
    createLightSender({ channel, createWorker: () => fake.worker }).start();
    fake.tick("other");
    fake.tick(null);
    expect(channel.sent).toHaveLength(0);
  });

  it("sends nothing from a main-thread timer when the Worker is silent (20.9)", () => {
    const fake = createFakeWorker();
    const channel = createFakeLightChannel();
    createLightSender({ channel, createWorker: () => fake.worker }).start();
    vi.advanceTimersByTime(60_000);
    expect(channel.sent).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses no random timing for ticks (20.2)", () => {
    const random = vi.spyOn(Math, "random");
    const fake = createFakeWorker();
    const channel = createFakeLightChannel();
    const sender = createLightSender({ channel, createWorker: () => fake.worker });
    sender.start();
    fake.tick();
    fake.tick();
    expect(random).not.toHaveBeenCalled();
    expect(fake.commands.filter((c) => c.type === "start")).toEqual([{ type: "start", intervalMs: 5000 }]);
  });

  it("stop tells the Worker to stop, terminates it, and later Hello sends nothing", () => {
    const fake = createFakeWorker();
    const channel = createFakeLightChannel();
    const sender = createLightSender({ channel, createWorker: () => fake.worker });
    sender.start();
    sender.stop();
    expect(fake.commands.at(-1)).toEqual({ type: "stop" });
    expect(fake.isTerminated()).toBe(true);
    channel.emitHello();
    expect(channel.sent).toHaveLength(0);
  });
});
