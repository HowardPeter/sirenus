/**
 * Plugin check (virtual-phone 10.6, 10.8, 10.9): the Web_App works without the phone.
 * Phone_Available is false when the Phone_Flag is off, so the flag-off cases replace the availability module
 * (the flag is a build-time define; a runtime stub of the constant cannot change it). The Audio_Url is
 * still present in the config, so only the flag can be the reason nothing happens. A flag-on control
 * proves the spies would see a relay. The source scan checks that `web/src/` and `web/virtual/` do not import each other.
 */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { DrillScenario, DrillSource } from "../../src/data/drill-source";
import type { DrillConfigState } from "../../src/data/live/drill-config";
import { createFakeLightPorts } from "../support/fake-light-ports";
import { setViewportWidth } from "../support/viewport";

const AUDIO = "https://audio.example.test/operator-audio";
const CONFIG: DrillConfigState = {
  status: "on",
  drillApiUrl: "https://drill.example.test",
  callMode: "stub",
  operatorAudioUrl: AUDIO,
};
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

let openSpy: MockInstance<typeof window.open>;
let lockRequest: ReturnType<typeof vi.fn>;
let channelCtor: ReturnType<typeof vi.fn>;
let workerCtor: ReturnType<typeof vi.fn>;
let fetchSpy: ReturnType<typeof vi.fn>;

beforeEach(() => {
  setViewportWidth(1440);
  openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
  // A lock manager that never grants: a request is recorded, nothing runs.
  lockRequest = vi.fn(() => new Promise<void>(() => undefined));
  Object.defineProperty(navigator, "locks", { value: { request: lockRequest }, configurable: true });
  channelCtor = vi.fn();
  workerCtor = vi.fn();
  fetchSpy = vi.fn();
  vi.stubGlobal(
    "BroadcastChannel",
    class {
      constructor(name: string) {
        channelCtor(name);
      }
      postMessage(): void {}
      addEventListener(): void {}
      removeEventListener(): void {}
      close(): void {}
    },
  );
  vi.stubGlobal(
    "Worker",
    class {
      constructor() {
        workerCtor();
      }
      postMessage(): void {}
      addEventListener(): void {}
      terminate(): void {}
    },
  );
  vi.stubGlobal("fetch", fetchSpy);
});

afterEach(() => {
  cleanup();
  vi.doUnmock("../../src/virtual-phone/availability");
  vi.resetModules();
  vi.unstubAllGlobals();
  openSpy.mockRestore();
  Reflect.deleteProperty(navigator, "locks");
});

/** Mounts the live state, the relay host and the shell, as `App.tsx` does, with fresh modules. */
async function mount(flagOn: boolean) {
  vi.resetModules();
  if (flagOn) {
    vi.doUnmock("../../src/virtual-phone/availability");
  } else {
    vi.doMock("../../src/virtual-phone/availability", () => ({
      isVirtualPhoneEnabled: () => false,
      isPhoneAvailable: () => false,
    }));
  }
  const { DrillStateProvider } = await import("../../src/app/drill-state");
  const { Providers } = await import("../../src/app/Providers");
  const { Shell } = await import("../../src/app/Shell");
  const { LiveStateProvider } = await import("../../src/app/live-state");
  const { createFixtureDataSource } = await import("../../src/data/fixture");
  const { PhoneRelayHost } = await import("../../src/virtual-phone/RelayHost");

  const start = vi.fn(async () => ({ ok: true as const, value: undefined }));
  const source = {
    listScenarios: vi.fn(async () => ({ ok: true as const, value: [scenario] })),
    listRuns: vi.fn(async () => ({ ok: true as const, value: [] })),
    start,
    end: vi.fn(async () => ({ ok: false as const, error: { kind: "server" as const } })),
  } as unknown as DrillSource;
  const noWorker = () => ({ postMessage: () => undefined, addEventListener: () => undefined, terminate: () => undefined });
  render(
    <MantineProvider>
      <Providers dataSource={createFixtureDataSource({ connection: "connected" })} lightPorts={createFakeLightPorts()}>
        <LiveStateProvider createWorker={noWorker}>
          <DrillStateProvider session={session as never} loadConfig={async () => CONFIG} createSource={() => source}>
            <PhoneRelayHost session={session as never} />
            <Shell level={0} sessionStatus="signed_in" isDemoUser={false} onSignIn={() => undefined} displayName="Ada">
              <p>screen</p>
            </Shell>
          </DrillStateProvider>
        </LiveStateProvider>
      </Providers>
    </MantineProvider>,
  );
  await waitFor(() => expect(screen.getByTestId("drill-control-start")).toBeTruthy());
  return { start };
}

describe("flag off: the Web_App works without the phone (10.8)", () => {
  it("shows no button and no notice even though the config has an Audio_Url", async () => {
    await mount(false);
    expect(screen.queryByTestId("phone-button")).toBeNull();
    expect(screen.queryByTestId("phone-notice")).toBeNull();
  });

  it("takes no lock, opens no channel and starts no worker", async () => {
    await mount(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(lockRequest).not.toHaveBeenCalled();
    expect(channelCtor).not.toHaveBeenCalledWith("sirenus-phone");
    expect(workerCtor).not.toHaveBeenCalled();
  });

  it("starts the drill as before: no popup, no blocked notice, start request sent", async () => {
    const h = await mount(false);
    fireEvent.click(screen.getByTestId("drill-control-start"));
    await screen.findByTestId("drill-scenario-s1");
    fireEvent.click(screen.getByTestId("drill-start-submit"));
    await waitFor(() => expect(h.start).toHaveBeenCalledWith("s1"));
    expect(openSpy).not.toHaveBeenCalled();
    expect(screen.queryByTestId("drill-phone-blocked")).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("flag on: control for the cases above", () => {
  it("shows the button and takes the relay lock, so the spies would see a relay", async () => {
    await mount(true);
    expect(screen.getByTestId("phone-button")).toBeTruthy();
    await waitFor(() => expect(lockRequest).toHaveBeenCalledWith("sirenus-phone-relay", expect.anything(), expect.anything()));
  });
});

describe("no import between web/src/ and web/virtual/ (10.6, 10.9)", () => {
  const webRoot = resolve(__dirname, "../..");
  const srcRoot = join(webRoot, "src");
  const virtualRoot = join(webRoot, "virtual");
  const EXT = /\.(ts|tsx|mts|js|jsx|mjs|css|html)$/;

  function walk(dir: string): string[] {
    if (!existsSync(dir)) return [];
    return readdirSync(dir).flatMap((name) => {
      if (name === "node_modules" || name === "screenshots") return [];
      const full = join(dir, name);
      return statSync(full).isDirectory() ? walk(full) : EXT.test(name) ? [full] : [];
    });
  }

  /** Relative specifiers from `from`, `import()`, `require()`, bare side-effect imports, CSS `@import` and HTML src/href. */
  function specifiers(text: string): string[] {
    const found: string[] = [];
    const patterns = [
      /\bfrom\s+["']([^"']+)["']/g,
      /\bimport\s*\(\s*["']([^"']+)["']/g,
      /\brequire\s*\(\s*["']([^"']+)["']/g,
      /\bimport\s+["']([^"']+)["']/g,
      /@import\s+(?:url\()?["']([^"']+)["']/g,
      /\b(?:src|href)=["']([^"']+)["']/g,
      /new URL\(\s*["']([^"']+)["']/g,
    ];
    for (const p of patterns) for (const m of text.matchAll(p)) found.push(m[1]!);
    return found;
  }

  function offenders(files: string[], forbiddenRoot: string, forbiddenAlias: RegExp): string[] {
    const bad: string[] = [];
    for (const file of files) {
      for (const spec of specifiers(readFileSync(file, "utf8"))) {
        if (forbiddenAlias.test(spec)) bad.push(`${file}: ${spec}`);
        if (!spec.startsWith(".")) continue;
        const target = resolve(dirname(file), spec);
        if (target === forbiddenRoot || target.startsWith(forbiddenRoot + sep)) bad.push(`${file}: ${spec}`);
      }
    }
    return bad;
  }

  it("scans a non-empty set of sources on each side", () => {
    expect(walk(srcRoot).length).toBeGreaterThan(0);
    expect(walk(join(virtualRoot, "phone")).length).toBeGreaterThan(0);
  });

  it("web/src/ imports nothing from web/virtual/", () => {
    expect(offenders(walk(srcRoot), virtualRoot, /(^|\/)virtual\/(phone|beacon)\b/)).toEqual([]);
  });

  it("web/virtual/ imports nothing from web/src/", () => {
    expect(offenders(walk(virtualRoot), srcRoot, /^(@\/|src\/)/)).toEqual([]);
  });
});
