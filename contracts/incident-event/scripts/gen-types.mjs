#!/usr/bin/env node
// Generates <version>/types.ts from <version>/schema.json.
//   npm run gen              write v0/types.ts
//   npm run gen:check        exit 1 if v0/types.ts is missing or out of date (for CI)
//   node scripts/gen-types.mjs v1 [--check]
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { compileFromFile } from "json-schema-to-typescript";

const args = process.argv.slice(2);
const check = args.includes("--check");
const version = args.find((a) => !a.startsWith("--")) ?? "v0";

const dir = fileURLToPath(new URL(`../${version}/`, import.meta.url));
const schemaPath = `${dir}schema.json`;
const outPath = `${dir}types.ts`;

const banner = `/* eslint-disable */
/**
 * GENERATED from contracts/incident-event/${version}/schema.json. Do not edit by hand.
 * Regenerate with: cd contracts/incident-event && npm run gen
 */`;

const ts = await compileFromFile(schemaPath, {
  cwd: dir,
  bannerComment: banner,
  strictIndexSignatures: true,
  unreachableDefinitions: false,
});

if (check) {
  const current = await readFile(outPath, "utf8").catch(() => null);
  if (current !== ts) {
    console.error(`${version}/types.ts is missing or stale. Run: npm run gen`);
    process.exit(1);
  }
  console.log(`${version}/types.ts is up to date.`);
} else {
  await writeFile(outPath, ts);
  console.log(`Wrote ${version}/types.ts`);
}
