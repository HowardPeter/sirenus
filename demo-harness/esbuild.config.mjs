import { build } from "esbuild";

// Bundles each Lambda handler into its own ESM file under dist/.
// @aws-sdk/client-ssm is provided by the Lambda Node 22 runtime.
// pg, @prisma/adapter-pg and the generated Prisma client are bundled in.
await build({
  entryPoints: {
    catalog: "src/catalog.ts",
    checkout: "src/checkout.ts",
  },
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  external: ["@aws-sdk/client-ssm"],
  // Bundled CJS deps (e.g. pg) call require(); provide it in ESM output.
  banner: {
    js: "import { createRequire as __createRequire } from 'module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: "info",
});

// Load_Generator: separate bundle, nothing external (includes scripts/seed-fixture.ts).
await build({
  entryPoints: ["src/loadgen.ts"],
  outfile: "dist/loadgen.mjs",
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  logLevel: "info",
});

// Nightmare Drill: separate call so the M1 bundles above stay unchanged.
// Scenario JSON is inlined; the Lambdas read no file at runtime.
await build({
  entryPoints: {
    "drill-api": "src/drill-api.ts",
    "drill-worker": "src/drill-worker.ts",
  },
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  loader: { ".json": "json" },
  banner: {
    js: "import { createRequire as __createRequire } from 'module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: "info",
});

// Audio_Handler of the virtual phone: its own bundle so the M1 and drill bundles stay unchanged.
// Imports services/shared/operator-script and operator-voice (pure modules) only.
await build({
  entryPoints: {
    "operator-audio": "src/operator-audio.ts",
  },
  outdir: "dist",
  outExtension: { ".js": ".mjs" },
  bundle: true,
  format: "esm",
  platform: "node",
  target: "node22",
  banner: {
    js: "import { createRequire as __createRequire } from 'module'; const require = __createRequire(import.meta.url);",
  },
  logLevel: "info",
});
