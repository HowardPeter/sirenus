/**
 * Interim light ports and `/light` exploration test (spec control-room-ui-fix, task 5; Property 4).
 * On unfixed code `src/light/interim-ports.tsx` does not exist and the production entry's light
 * ports throw, so `/light` renders no page.
 *
 * Contract assumed from design "Interim ports": the module exports `interimLightPorts`
 * (a LightPorts); the dot exposes `data-display-state` like the test fake.
 *
 * **Validates: Requirements 1.4, 2.11, 2.12, 2.13, 2.14, 2.15**
 */
import { render, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WebConfig } from "../../src/config/load";
import type { LightPorts } from "../../src/light/ports";

const hoisted = vi.hoisted(() => ({ mounted: [] as unknown[] }));

vi.mock("react-dom/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom/client")>();
  return {
    ...actual,
    createRoot: ((container: Element, options?: unknown) => {
      if (container instanceof Element && container.id === "root") {
        return { render: (el: unknown) => void hoisted.mounted.push(el), unmount: () => {} };
      }
      return (actual.createRoot as (c: Element, o?: unknown) => unknown)(container, options);
    }) as unknown as typeof actual.createRoot,
  };
});

const config: WebConfig = {
  region: "us-east-1",
  apiUrl: "https://api.example.test",
  wsUrl: "wss://ws.example.test",
  userPoolId: "us-east-1_abc",
  userPoolClientId: "client",
  cognitoDomain: "auth.example.test",
  tier1WaitSeconds: 90,
  tier2WaitSeconds: 60,
};

// Variable specifier so a missing module fails the test, not the whole file's collection.
const INTERIM = "../../src/light/interim-ports";
async function loadPorts(): Promise<LightPorts> {
  const mod = (await import(/* @vite-ignore */ INTERIM)) as { interimLightPorts: LightPorts };
  return mod.interimLightPorts;
}

beforeEach(() => {
  hoisted.mounted.length = 0;
  document.body.innerHTML = '<div id="root"></div>';
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetModules();
  sessionStorage.clear();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("interim light ports never throw", () => {
  it("channel: send does nothing and onHello never fires (2.13)", async () => {
    const { channel } = await loadPorts();
    const hello = vi.fn();
    let off: (() => void) | undefined;
    expect(() => {
      channel.send({ state: 2, sentAt: 1 });
      off = channel.onHello(hello);
      channel.send({ state: "no-data", sentAt: 2 });
    }).not.toThrow();
    expect(typeof off).toBe("function");
    expect(() => off?.()).not.toThrow();
    expect(hello).not.toHaveBeenCalled();
  });

  it("window: open returns not opened and not blocked (2.14)", async () => {
    const { window: lightWindow } = await loadPorts();
    expect(lightWindow.open()).toEqual({ opened: false, blocked: false });
  });

  it("window: reports itself unavailable so the light button is disabled (P9; control-room-ux 1.5)", async () => {
    const { window: lightWindow } = await loadPorts();
    expect(lightWindow.available).toBe(false);
  });

  it("light slot: a static dot of the given size for the Display_State (2.15)", async () => {
    const { Light } = await loadPorts();
    const { container, rerender } = render(<Light state={2} size={28} />);
    const dot = container.querySelector("[data-display-state]") as HTMLElement;
    expect(dot.getAttribute("data-display-state")).toBe("2");
    expect(dot.getAttribute("data-size")).toBe("28");
    expect(dot.getAttribute("style")).toBeNull();
    expect(container.querySelector("audio, video, animate, [style*='animation']")).toBeNull();
    rerender(<Light state="offline" size={24} />);
    expect(container.querySelector("[data-display-state]")?.getAttribute("data-display-state")).toBe("offline");
  });
});

describe("/light page", () => {
  it("shows the no-data dot with no session (1.4, 2.11, 2.12)", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/config.json")) {
        return new Response(JSON.stringify(config), { headers: { "content-type": "application/json" } });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);
    window.history.replaceState(null, "", "/light");
    vi.spyOn(console, "error").mockImplementation(() => {});

    await import("../../src/main");
    expect(hoisted.mounted).toHaveLength(1);
    const { container } = render(hoisted.mounted[0] as ReactElement);

    await waitFor(() => {
      const dot = container.querySelector("[data-display-state]");
      expect(dot?.getAttribute("data-display-state")).toBe("no-data");
    });
    // No session: no sign-in redirect state and no call besides config.json.
    expect(Object.keys(sessionStorage).some((k) => k.startsWith("oidc."))).toBe(false);
    expect(fetchMock.mock.calls.every(([u]) => String(u).endsWith("/config.json"))).toBe(true);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
