import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

export const FIXTURE_MODE = "fixture";

/** Rollup inputs: the fixture page is an input only in mode `fixture` (12.5). */
export function htmlInputs(mode: string): Record<string, string> {
  return {
    index: resolve(__dirname, "index.html"),
    ...(mode === FIXTURE_MODE && { fixture: resolve(__dirname, "fixture.html") }),
  };
}

/** Dev only: every page path serves the fixture page, so a route plus `?scenario=` works on reload. */
function fixtureRoutes(): Plugin {
  return {
    name: "sirenus-fixture-routes",
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        const [path = "", query] = (req.url ?? "").split("?");
        const isPage = !path.includes(".") && !path.startsWith("/@") && !path.startsWith("/node_modules");
        if (isPage) req.url = `/fixture.html${query === undefined ? "" : `?${query}`}`;
        next();
      });
    },
  };
}

export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === FIXTURE_MODE ? [fixtureRoutes()] : [])],
  server: {
    port: mode === FIXTURE_MODE ? 5174 : 5173,
    strictPort: true,
    // The fixture reads the golden replies of `services/tests/golden/`.
    fs: { allow: [resolve(__dirname, "..")] },
  },
  build: { rollupOptions: { input: htmlInputs(mode) } },
}));
