/** Data_Source seam and web independence (task 11.10): 18.1, 18.3, 19.2, 19.3. */
import "../support/jsdom-stubs";
import { MantineProvider } from "@mantine/core";
import { render, screen } from "@testing-library/react";
import { createElement } from "react";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Providers } from "../../src/app/Providers";
import { createFixtureDataSource } from "../../src/data/fixture";
import { IncidentScreen } from "../../src/screens/incident";
import { Overview } from "../../src/screens/overview";
import { ReviewScreen } from "../../src/screens/review";
import { createFakeLightPorts } from "../support/fake-light-ports";

const webRoot = join(__dirname, "..", "..");
const srcDir = join(webRoot, "src");

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** Source text without comments, so prose such as "refetch" or "no fetch" never matches. */
function code(path: string): string {
  return readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

const importSpecifiers = (text: string): string[] =>
  [...text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1] ?? "");

describe("screens render with the fixture source and no session (18.3, 19.2)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function renderWith(node: ReturnType<typeof createElement>) {
    const fetchSpy = vi.fn(() => Promise.reject(new Error("network used")));
    const socketSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    vi.stubGlobal("WebSocket", socketSpy);
    sessionStorage.clear();
    localStorage.clear();
    render(
      createElement(
        MantineProvider,
        null,
        createElement(
          Providers,
          { dataSource: createFixtureDataSource(), lightPorts: createFakeLightPorts() },
          node,
        ),
      ),
    );
    return { fetchSpy, socketSpy };
  }

  it("Overview shows the fixture incidents without network or storage", async () => {
    const { fetchSpy, socketSpy } = renderWith(
      createElement(Overview, { tierWaitSeconds: { 1: 20, 2: 20 }, onSelect: () => undefined }),
    );
    expect(await screen.findByTestId("open-list")).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(socketSpy).not.toHaveBeenCalled();
    expect(localStorage.length + sessionStorage.length).toBe(0);
  });

  it("Incident screen shows the fixture incident without network", async () => {
    const { fetchSpy, socketSpy } = renderWith(createElement(IncidentScreen, { incidentId: "inc-open-1" }));
    expect(await screen.findByText("Fixture alarm in ALARM")).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(socketSpy).not.toHaveBeenCalled();
  });

  it("Review screen shows the fixture review without network", async () => {
    const { fetchSpy, socketSpy } = renderWith(createElement(ReviewScreen));
    expect(await screen.findByTestId("review-list")).toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(socketSpy).not.toHaveBeenCalled();
  });
});

describe("no screen file reaches around the seam (18.1)", () => {
  const screenFiles = sourceFiles(join(srcDir, "screens"));

  it("finds screen files to scan", () => {
    expect(screenFiles.length).toBeGreaterThan(0);
  });

  it.each(screenFiles.map((f) => [relative(srcDir, f), f] as const))(
    "%s uses no fetch, socket, live source, oidc or demo-harness",
    (_name, file) => {
      const text = code(file);
      expect(text).not.toMatch(/\bfetch\s*\(/);
      expect(text).not.toMatch(/\b(?:WebSocket|EventSource|XMLHttpRequest)\b/);
      for (const spec of importSpecifiers(text)) {
        expect(spec).not.toMatch(/demo-harness/);
        // The pure message parser (9.8) is the one live module a screen may use.
        if (/data\/live/.test(spec)) expect(spec).toMatch(/data\/live\/parse-message$/);
        expect(spec).not.toMatch(/^oidc-client-ts/);
        expect(spec).not.toMatch(/auth\/session/);
      }
    },
  );
});

describe("web depends on nothing under demo-harness or infra/demo (19.3)", () => {
  it("no web source file or package manifest names them", () => {
    for (const file of sourceFiles(srcDir)) {
      const text = code(file);
      expect(text, relative(webRoot, file)).not.toMatch(/demo-harness/);
      expect(text, relative(webRoot, file)).not.toMatch(/infra\/demo/);
    }
    const pkg = readFileSync(join(webRoot, "package.json"), "utf8");
    expect(pkg).not.toMatch(/demo-harness|infra\/demo/);
  });
});
