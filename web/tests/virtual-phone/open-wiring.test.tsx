/**
 * Open wiring (virtual-phone 1.1, 1.6 to 1.9, 2.1, 2.2, 2.6, 2.7, 10.8, 10.10): the button shows only with an
 * Audio_Url, the start click opens the Phone_Window as its first statement, a blocked popup shows the notice
 * and still sends the start, the "opened" notice lasts 5 s. `window.open` is spied; nothing is fetched.
 */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { DrillStateProvider } from "../../src/app/drill-state";
import { Providers } from "../../src/app/Providers";
import { Shell } from "../../src/app/Shell";
import { createFixtureDataSource } from "../../src/data/fixture";
import type { DrillScenario, DrillSource } from "../../src/data/drill-source";
import type { DrillConfigState } from "../../src/data/live/drill-config";
import { drillText, labels } from "../../src/text/ui-text";
import { PHONE_URL, PHONE_WINDOW_NAME } from "../../src/virtual-phone/window-port";
import { createFakeLightPorts } from "../support/fake-light-ports";
import { setViewportWidth } from "../support/viewport";

const AUDIO = "https://audio.example.test/operator-audio";
const base = { status: "on", drillApiUrl: "https://drill.example.test", callMode: "stub" } as const;
const WITH_AUDIO: DrillConfigState = { ...base, operatorAudioUrl: AUDIO };
const WITHOUT_AUDIO: DrillConfigState = { ...base };
const session = { getAccessToken: async () => "t", renew: async () => true };
const scenario: DrillScenario = {
  id: "s1",
  order: 1,
  title: "The slow morning",
  postmortem: { company: "Example Co", date: "2020-01-01", url: "https://example.test/postmortem" },
  breaks: "Checkout slows down",
  story: "A short story.",
  maxDurationSeconds: 900,
};

type StartResult = { ok: false; error: { kind: "server" } } | { ok: true; value: unknown };

let openSpy: MockInstance<typeof window.open>;
let fetchSpy: ReturnType<typeof vi.fn>;
let handle: { location: { href: string }; focus: ReturnType<typeof vi.fn> } | null;

beforeEach(() => {
  handle = { location: { href: "about:blank" }, focus: vi.fn() };
  openSpy = vi.spyOn(window, "open").mockImplementation(() => handle as unknown as Window | null);
  fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  openSpy.mockRestore();
  setViewportWidth(1440);
});

function mount(config: DrillConfigState, start?: (id: string) => Promise<StartResult>, level: 0 | 3 = 0) {
  setViewportWidth(1440);
  const startFn = vi.fn(start ?? (async () => ({ ok: false, error: { kind: "server" } }) as StartResult));
  const source = {
    listScenarios: vi.fn(async () => ({ ok: true as const, value: [scenario] })),
    listRuns: vi.fn(async () => ({ ok: true as const, value: [] })),
    start: startFn,
    end: vi.fn(async () => ({ ok: false as const, error: { kind: "server" as const } })),
  } as unknown as DrillSource;
  render(
    <MantineProvider>
      <Providers dataSource={createFixtureDataSource({ connection: "connected" })} lightPorts={createFakeLightPorts()}>
        <DrillStateProvider session={session as never} loadConfig={async () => config} createSource={() => source}>
          <Shell level={level} sessionStatus="signed_in" isDemoUser={false} onSignIn={() => undefined} displayName="Ada">
            <p>screen</p>
          </Shell>
        </DrillStateProvider>
      </Providers>
    </MantineProvider>,
  );
  return { start: startFn };
}

async function openStartDialog() {
  await waitFor(() => expect(screen.getByTestId("drill-control-start")).toBeTruthy());
  fireEvent.click(screen.getByTestId("drill-control-start"));
  await screen.findByTestId("drill-scenario-s1");
}

describe("button (2.1, 2.2, 10.10)", () => {
  it("is present with an Audio_Url and opens the window by name on click (2.4)", async () => {
    mount(WITH_AUDIO);
    const button = await screen.findByTestId("phone-button");
    expect(button.textContent).toContain(labels.openPhone);
    fireEvent.click(button);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy.mock.calls[0]![1]).toBe(PHONE_WINDOW_NAME);
    expect(handle!.location.href).toBe(PHONE_URL);
  });

  it("is hidden without an Audio_Url, and nothing opens", async () => {
    mount(WITHOUT_AUDIO);
    await waitFor(() => expect(screen.getByTestId("drill-control-start")).toBeTruthy());
    expect(screen.queryByTestId("phone-button")).toBeNull();
    expect(screen.queryByRole("button", { name: labels.openPhone })).toBeNull();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("does not show the button while the drill is off", async () => {
    mount({ status: "off" });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId("phone-button")).toBeNull();
  });
});

describe("notice (2.6, 2.7)", () => {
  it("shows the opened text and clears it after 5 s", async () => {
    mount(WITH_AUDIO);
    const button = await screen.findByTestId("phone-button");
    vi.useFakeTimers();
    fireEvent.click(button);
    expect(screen.getByTestId("phone-notice").textContent).toContain(labels.phoneOpened);
    act(() => void vi.advanceTimersByTime(4999));
    expect(screen.queryByTestId("phone-notice")).not.toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.queryByTestId("phone-notice")).toBeNull();
  });

  it("shows the blocked text with a link to the Phone_Url and keeps it past 5 s", async () => {
    handle = null;
    mount(WITH_AUDIO);
    const button = await screen.findByTestId("phone-button");
    vi.useFakeTimers();
    fireEvent.click(button);
    const notice = screen.getByTestId("phone-notice");
    expect(notice.textContent).toContain(labels.phoneBlocked);
    const link = screen.getByRole("link", { name: labels.phoneBlockedLink });
    expect(link.getAttribute("href")).toBe(PHONE_URL);
    act(() => void vi.advanceTimersByTime(30000));
    expect(screen.queryByTestId("phone-notice")).not.toBeNull();
  });
});

describe("Start dialog (1.1, 1.6 to 1.9, 10.8)", () => {
  it("opens the window as the first statement: before the start request and before any state change (1.1, 1.8)", async () => {
    let atOpen: { startCalls: number; label: string | null } | undefined;
    const h = mount(WITH_AUDIO);
    await openStartDialog();
    openSpy.mockImplementation(() => {
      atOpen = {
        startCalls: h.start.mock.calls.length,
        label: screen.getByTestId("drill-start-submit").textContent,
      };
      return handle as unknown as Window | null;
    });
    fireEvent.click(screen.getByTestId("drill-start-submit"));
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(atOpen).toEqual({ startCalls: 0, label: drillText.startButton });
    await waitFor(() => expect(h.start).toHaveBeenCalledWith("s1"));
  });

  it("a blocked popup shows the notice with a link, keeps the dialog open and still sends the start (1.6, 1.7)", async () => {
    handle = null;
    const h = mount(WITH_AUDIO, async () => ({ ok: true, value: undefined }));
    await openStartDialog();
    fireEvent.click(screen.getByTestId("drill-start-submit"));
    await waitFor(() => expect(h.start).toHaveBeenCalledWith("s1"));
    const notice = await screen.findByTestId("drill-phone-blocked");
    expect(notice.textContent).toContain(labels.phoneBlockedAfterStart);
    expect(notice.textContent).not.toContain("try again");
    expect(screen.getByRole("link", { name: labels.phoneBlockedLink }).getAttribute("href")).toBe(PHONE_URL);
    expect(screen.queryByTestId("drill-start-submit")).not.toBeNull();
  });

  it("after a started drill with a blocked popup, Start is disabled and cannot send a second start", async () => {
    handle = null;
    const h = mount(WITH_AUDIO, async () => ({ ok: true, value: undefined }));
    await openStartDialog();
    const submit = screen.getByTestId("drill-start-submit") as HTMLButtonElement;
    fireEvent.click(submit);
    await screen.findByTestId("drill-phone-blocked");
    await waitFor(() => expect(submit.disabled).toBe(true));
    fireEvent.click(submit);
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledTimes(1);
  });

  it("a failed start keeps the opened window: one open, no second open, alert shown (1.9)", async () => {
    const h = mount(WITH_AUDIO);
    await openStartDialog();
    fireEvent.click(screen.getByTestId("drill-start-submit"));
    await screen.findByTestId("drill-start-alert");
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("drill-phone-blocked")).toBeNull();
  });

  it("a blocked popup and a failed start show both the failure and the phone notice; Start stays enabled (1.6)", async () => {
    handle = null;
    const h = mount(WITH_AUDIO);
    await openStartDialog();
    fireEvent.click(screen.getByTestId("drill-start-submit"));
    await screen.findByTestId("drill-start-alert");
    expect(h.start).toHaveBeenCalledTimes(1);
    const notice = await screen.findByTestId("drill-phone-blocked");
    expect(notice.textContent).toContain(labels.phoneBlocked);
    expect(notice.querySelector(`a[href="${PHONE_URL}"]`)).not.toBeNull();
    expect(screen.getByTestId("drill-start-submit")).not.toBeDisabled();
  });

  it("without an Audio_Url the start opens nothing and is sent as before (10.8)", async () => {
    const h = mount(WITHOUT_AUDIO);
    await openStartDialog();
    fireEvent.click(screen.getByTestId("drill-start-submit"));
    await waitFor(() => expect(h.start).toHaveBeenCalledWith("s1"));
    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId("drill-phone-blocked")).toBeNull();
  });
});

describe("level 3 Rail (2.1)", () => {
  it("keeps the phone button in the Rail and opens the window on click", async () => {
    mount(WITH_AUDIO, undefined, 3);
    await screen.findByTestId("rail");
    const button = await screen.findByTestId("phone-button");
    expect(button.textContent).toContain(labels.phoneShort);
    fireEvent.click(button);
    expect(openSpy).toHaveBeenCalledTimes(1);
  });
});

describe("no other opener, no request (1.4, 10.10)", () => {
  it("opens nothing on load or while scenarios load, and fetches nothing to find the window", async () => {
    mount(WITH_AUDIO);
    await openStartDialog();
    expect(openSpy).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
