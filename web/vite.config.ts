import { existsSync } from "node:fs";
import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

export const FIXTURE_MODE = "fixture";

/** The one check behind both the page list and the Light_Flag (virtual-light 10.3). */
const BEACON_PAGE = resolve(__dirname, "virtual/beacon/index.html");
export const LIGHT_FLAG = existsSync(BEACON_PAGE);

/** The one check behind both the page list and the Phone_Flag (virtual-phone 10.5, 10.7). */
const PHONE_PAGE = resolve(__dirname, "virtual/phone/index.html");
export const PHONE_FLAG = existsSync(PHONE_PAGE);

/** Rollup inputs: the fixture page only in mode `fixture` (12.5); each virtual page only when its file exists. */
export function htmlInputs(mode: string, flags = { light: LIGHT_FLAG, phone: PHONE_FLAG }): Record<string, string> {
  return {
    index: resolve(__dirname, "index.html"),
    ...(mode === FIXTURE_MODE && { fixture: resolve(__dirname, "fixture.html") }),
    ...(flags.light && { "virtual/beacon/index": BEACON_PAGE }),
    ...(flags.phone && { "virtual/phone/index": PHONE_PAGE }),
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
  define: {
    __SIRENUS_VIRTUAL_LIGHT__: JSON.stringify(LIGHT_FLAG),
    __SIRENUS_VIRTUAL_PHONE__: JSON.stringify(PHONE_FLAG),
  },
  server: {
    port: mode === FIXTURE_MODE ? 5174 : 5173,
    strictPort: true,
    // The fixture reads the golden replies of `services/tests/golden/`.
    fs: { allow: [resolve(__dirname, "..")] },
  },
  build: { rollupOptions: { input: htmlInputs(mode) } },
}));
