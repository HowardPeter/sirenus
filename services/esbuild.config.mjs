import { build, formatMessages } from "esbuild";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const servicesDir = path.dirname(fileURLToPath(import.meta.url));

// One bundle per handler: name -> entry file (relative to workDir).
const defaultEntries = {
  "cloudwatch-adapter": "cloudwatch-adapter/index.ts",
  ingest: "ingest/index.ts",
  "ack-api": "ack-api/index.ts",
  "notify-light": "notify-light/index.ts",
  "notify-call": "notify-call/index.ts",
  "mark-wait-ended": "mark-wait-ended/index.ts",
  "operator-flow-ack": "operator-flow-ack/index.ts",
  "web-read": "web-read/index.ts",
  "web-context": "web-context/index.ts",
  "ws-connect": "ws-connect/index.ts",
  "ws-authorizer": "ws-authorizer/index.ts",
  "ws-push": "ws-push/index.ts",
};

// Bundled CJS deps (ajv, parts of the AWS SDK) call require(); provide it in ESM output.
const banner =
  "import { createRequire as __createRequire } from 'module'; const require = __createRequire(import.meta.url);";

/**
 * Builds each handler on its own. A failure in one never stops the others.
 * Output is kept in memory, then written to a dot-prefixed temp file and renamed,
 * so a crash mid-write never leaves a partial bundle under the final name.
 * A failed handler has any older bundle deleted, so a stale one never looks current.
 */
export async function buildAll({
  entries = defaultEntries,
  outDir = path.join(servicesDir, "dist"),
  workDir = servicesDir,
} = {}) {
  const absWorkDir = path.resolve(workDir);
  const absOutDir = path.resolve(absWorkDir, outDir);
  const built = [];
  const failed = [];

  await mkdir(absOutDir, { recursive: true });

  for (const [name, entry] of Object.entries(entries)) {
    const finalPath = path.join(absOutDir, `${name}.mjs`);
    const tmpPath = path.join(absOutDir, `.${name}.mjs.tmp`);
    try {
      const result = await build({
        entryPoints: [path.resolve(absWorkDir, entry)],
        outfile: finalPath,
        bundle: true,
        format: "esm",
        platform: "node",
        target: "node22",
        external: [],
        banner: { js: banner },
        minify: false,
        sourcemap: false,
        metafile: false,
        legalComments: "none",
        absWorkingDir: absWorkDir,
        write: false,
        logLevel: "silent",
      });
      const file = result.outputFiles?.find((f) => f.path === finalPath);
      if (!file) {
        throw new Error("esbuild produced no output file");
      }
      await writeFile(tmpPath, file.contents);
      await rename(tmpPath, finalPath);
      built.push(name);
    } catch (err) {
      await rm(tmpPath, { force: true }).catch(() => {});
      await rm(finalPath, { force: true }).catch(() => {});
      failed.push(name);
      process.stderr.write(
        `build failed: ${name}: ${await describe(err)}\n` +
          `any earlier dist/${name}.mjs was deleted\n`,
      );
      process.exitCode = 1;
    }
  }

  return { built, failed };
}

async function describe(err) {
  const errors = err && Array.isArray(err.errors) ? err.errors : null;
  if (errors && errors.length > 0) {
    const lines = await formatMessages(errors, { kind: "error", color: false });
    return lines.join("").trim();
  }
  return err instanceof Error ? err.message : String(err);
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  import.meta.url === new URL(`file://${path.resolve(process.argv[1])}`).href;

if (invokedDirectly) {
  await buildAll();
}
