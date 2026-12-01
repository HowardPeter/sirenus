// Component tests for the Phone_Window page: every state renders with no backend, the window
// title follows the state, and throwing stubs prove the page uses no fetch, WebSocket or storage.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPhoneAdapter, type ChannelLike, type PhoneAdapter } from "../../src/phone-adapter";
import { PhoneProvider } from "../../src/phone-provider";
import { PhoneWindowPage } from "../../src/phone-window";
import { PHONE_TEXT, windowTitle } from "../../src/phone-text";
import type { Screen } from "../../src/phone-machine";

const THROW = (what: string) => () => {
  throw new Error(`${what} must not be used by the Phone_Window (8.8)`);
};

class FakeAudio {
  src = "";
  loop = false;
  currentTime = 0;
  play() {
    return Promise.resolve();
  }
  pause() {}
  addEventListener() {}
}

interface Harness {
  adapter: PhoneAdapter;
  posted: unknown[];
  lightPosted: unknown[];
  receive(message: unknown): void;
}

function mount(): Harness {
  const posted: unknown[] = [];
  const lightPosted: unknown[] = [];
  const channel: ChannelLike = {
    postMessage: (m) => posted.push(m),
    onmessage: null,
    close() {},
  };
  const adapter = createPhoneAdapter({
    createChannel: () => channel,
    createAudio: () => new FakeAudio(),
    createObjectUrl: () => "blob:fake",
    revokeObjectUrl: () => undefined,
    ringUrl: () => "blob:ring",
    setTimer: () => 0, // no real timers: tests dispatch ticks themselves
    clearTimer: () => undefined,
    createLightChannel: () => ({ postMessage: (m) => void lightPosted.push(m), close() {} }),
  });
  render(
    <PhoneProvider>
      <PhoneWindowPage adapter={adapter} />
    </PhoneProvider>,
  );
  return {
    adapter,
    posted,
    lightPosted,
    receive: (message) => act(() => channel.onmessage?.({ data: message })),
  };
}

const call = (type: string, extra: Record<string, unknown> = {}) => ({
  kind: "call-event",
  type,
  incidentId: "inc-0001",
  at: "2026-11-27T09:15:04.000Z",
  ...extra,
});
const ring = {
  tier: 1,
  name: "Alex Rivera",
  role: "Primary on-call",
};

function expectTitle(screenName: Screen) {
  expect(document.title).toBe(windowTitle(screenName));
  expect(document.title.endsWith(" — Sirenus phone")).toBe(true);
}

function toInCall(h: Harness) {
  h.receive(call("call_requested", ring));
  fireEvent.click(screen.getByTestId("answer"));
}

describe("Phone_Window page", () => {
  beforeEach(() => {
    vi.spyOn(window, "focus").mockImplementation(() => undefined); // jsdom: not implemented
    vi.stubGlobal("fetch", THROW("fetch"));
    vi.stubGlobal(
      "WebSocket",
      class {
        constructor() {
          throw new Error("WebSocket must not be used by the Phone_Window (8.8)");
        }
      },
    );
    const throwing = new Proxy({}, { get: THROW("storage"), set: THROW("storage") });
    vi.stubGlobal("localStorage", throwing);
    vi.stubGlobal("sessionStorage", throwing);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders Waiting with its line and title, no backend (3.1, 10.1)", () => {
    mount();
    expect(screen.getByText(PHONE_TEXT.waiting.line)).toBeInTheDocument();
    expect(screen.queryByTestId("phone-notice")).toBeNull();
    expectTitle("waiting");
    expect(document.title).toBe("Waiting — Sirenus phone");
  });

  it("shows the offline notice while Waiting after the link timer (7.3)", () => {
    const h = mount();
    act(() => h.adapter.dispatch({ type: "timer", timer: "hello" }));
    expect(screen.getByTestId("phone-notice")).toHaveTextContent(PHONE_TEXT.offlineNotice);
  });

  it("renders Ringing with the incoming call, Tier, name and role (3.4, 10.1)", () => {
    const h = mount();
    h.receive(call("call_requested", ring));
    expect(screen.getByText("Incoming call", { selector: "p" })).toBeInTheDocument();
    const who = screen.getByTestId("phone-who");
    expect(who).toHaveTextContent("Tier 1");
    expect(who).toHaveTextContent("Alex Rivera");
    expect(who).toHaveTextContent("Primary on-call");
    expect(screen.getByTestId("answer")).toBeInTheDocument();
    expect(screen.getByTestId("decline")).toBeInTheDocument();
    expect(document.title).toBe("Incoming call — Sirenus phone");
  });

  it("renders In_Call with timer, Tier, replays and an open keypad (4.2, 10.3, 10.1)", () => {
    const h = mount();
    toInCall(h);
    expect(screen.getByTestId("phone-status")).toHaveTextContent(`${PHONE_TEXT.inCall.replaysLeft} 3`);
    expect(screen.getByText(/00:00/)).toBeInTheDocument();
    expect(screen.getByText(/Tier 1/)).toBeInTheDocument();
    for (const k of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"]) {
      expect(screen.getByTestId(`key-${k}`)).toBeVisible();
    }
    expect(screen.getByTestId("hang-up")).toBeInTheDocument();
    expectTitle("in_call");
    expect(document.title).toBe("In call — Sirenus phone");
  });

  it("rings only keys 1 and 9 (10.4)", () => {
    const h = mount();
    toInCall(h);
    const ringed = screen
      .getAllByTestId(/^key-/)
      .filter((el) => el.hasAttribute("data-ring"))
      .map((el) => el.getAttribute("data-testid"));
    expect(ringed.sort()).toEqual(["key-1", "key-9"]);
  });

  it("draws a handset in every state (10.2)", () => {
    const h = mount();
    expect(screen.getByTestId("phone-handset")).toBeInTheDocument();
    h.receive(call("call_requested", ring));
    expect(screen.getByTestId("phone-handset").querySelector("svg.phone-icon")).not.toBeNull();
    fireEvent.click(screen.getByTestId("answer"));
    expect(screen.getByTestId("hang-up").querySelector("svg.phone-icon")).not.toBeNull();
  });

  it("renders Missed after Decline (10.1)", () => {
    const h = mount();
    h.receive(call("call_requested", ring));
    fireEvent.click(screen.getByTestId("decline"));
    expect(screen.getByTestId("phone-message")).toHaveTextContent(PHONE_TEXT.missed.title);
    expect(document.title).toBe("Missed call — Sirenus phone");
  });

  it("renders Result after key 1 and an ack result (10.1)", () => {
    const h = mount();
    toInCall(h);
    fireEvent.click(screen.getByTestId("key-1"));
    const ack = h.posted.find((m) => (m as { kind: string }).kind === "ack-request") as {
      requestId: string;
    };
    h.receive({ kind: "ack-result", requestId: ack.requestId, result: "acked" });
    expect(screen.getByTestId("phone-message")).toHaveTextContent("Acknowledged. Escalation stopped.");
    expect(screen.getByTestId("phone-message")).toHaveTextContent("You pressed 1.");
    expect(document.title).toBe("Call ended — Sirenus phone");
  });

  it("renders Closed after `closed` (10.1)", () => {
    const h = mount();
    h.receive(call("call_requested", ring));
    h.receive(call("closed"));
    expect(screen.getByTestId("phone-message")).toHaveTextContent("Incident closed");
    expect(document.title).toBe("Incident closed — Sirenus phone");
  });

  it("sets the title for every state", () => {
    const states: Screen[] = ["waiting", "ringing", "in_call", "missed", "result", "closed"];
    for (const s of states) expect(windowTitle(s)).toBe(`${PHONE_TEXT.stateName[s]} — Sirenus phone`);
  });

  it("uses no fetch, WebSocket or storage across a full call (8.8)", () => {
    const fetchSpy = vi.fn(THROW("fetch"));
    const wsSpy = vi.fn();
    const storageSpy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(THROW("storage"));
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("WebSocket", wsSpy);
    const h = mount();
    toInCall(h);
    h.receive({
      kind: "audio-reply",
      requestId: (h.posted.find((m) => (m as { kind: string }).kind === "audio-request") as {
        requestId: string;
      }).requestId,
      ok: true,
      bytes: new ArrayBuffer(4),
      mime: "audio/mpeg",
    });
    fireEvent.click(screen.getByTestId("key-9"));
    fireEvent.click(screen.getByTestId("key-1"));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(wsSpy).not.toHaveBeenCalled();
    expect(storageSpy).not.toHaveBeenCalled();
    storageSpy.mockRestore();
  });

  it("shows the light tip while ringing and quiets the light only while in a call (owner request)", () => {
    const h = mount();
    act(() => h.adapter.start());
    h.receive(call("call_requested", ring));
    expect(screen.getByTestId("light-tip")).toHaveTextContent(PHONE_TEXT.ringing.lightTip);
    expect(h.lightPosted).toEqual([]);
    fireEvent.click(screen.getByTestId("answer"));
    expect(h.lightPosted).toEqual([{ kind: "phone-call", active: true }]);
    fireEvent.click(screen.getByTestId("hang-up"));
    expect(h.lightPosted).toEqual([
      { kind: "phone-call", active: true },
      { kind: "phone-call", active: false },
    ]);
    act(() => h.adapter.stop());
  });
});
