import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

afterEach(() => {
  cleanup();
});

// Node 25+ ships its own localStorage/sessionStorage globals, which shadow
// jsdom's. Reinstall jsdom's Storage objects when the built-ins are not jsdom's.
// Vitest exposes the JSDOM instance as `globalThis.jsdom`.
{
  const jsdomWindow = (globalThis as { jsdom?: { window: Window } }).jsdom?.window;
  if (jsdomWindow) {
    for (const name of ["localStorage", "sessionStorage"] as const) {
      let current: unknown;
      try {
        current = (globalThis as Record<string, unknown>)[name];
      } catch {
        current = undefined;
      }
      const own = jsdomWindow[name];
      if (current !== own) {
        for (const target of [globalThis, window] as object[]) {
          Object.defineProperty(target, name, { configurable: true, get: () => own });
        }
      }
    }
  }
}

// Stubs for the entry test: jsdom has no Worker and no WebSocket usable offline.
if (typeof globalThis.Worker === "undefined") {
  class WorkerStub {
    onmessage: ((e: MessageEvent) => void) | null = null;
    onerror: ((e: ErrorEvent) => void) | null = null;
    constructor(_url?: string | URL, _options?: WorkerOptions) {}
    postMessage(_message: unknown): void {}
    terminate(): void {}
    addEventListener(): void {}
    removeEventListener(): void {}
  }
  globalThis.Worker = WorkerStub as unknown as typeof Worker;
}
if (typeof globalThis.WebSocket === "undefined") {
  class WebSocketStub {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 0;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    onerror: (() => void) | null = null;
    onmessage: ((e: MessageEvent) => void) | null = null;
    constructor(public url: string, _protocols?: string | string[]) {}
    send(_data: unknown): void {}
    close(): void {
      this.readyState = 3;
    }
    addEventListener(): void {}
    removeEventListener(): void {}
  }
  globalThis.WebSocket = WebSocketStub as unknown as typeof WebSocket;
}

// Mantine needs matchMedia and ResizeObserver, which jsdom lacks.
if (typeof window !== "undefined") {
  if (typeof window.matchMedia !== "function") {
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => undefined,
        removeListener: () => undefined,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => false,
      }),
    });
  }
  if (typeof globalThis.ResizeObserver === "undefined") {
    class ResizeObserverStub {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = ResizeObserverStub as unknown as typeof ResizeObserver;
  }
}

// jsdom has no Web Locks. Phone_Available checks for them (a phone without a relay can never ring),
// so install a stub that never grants: the relay stays idle unless a test installs its own fake.
if (typeof navigator !== "undefined" && !("locks" in navigator)) {
  const request = (_name: string, options: { signal?: AbortSignal }, _cb: () => Promise<void>) =>
    new Promise<never>((_resolve, reject) => {
      options.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    });
  Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
}
