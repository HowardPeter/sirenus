import { dirname, isAbsolute, resolve, sep } from "node:path";

// Pure scanner behind guard.test.ts (Requirement 16). No I/O.
// The banned strings are built by concatenation so this file does not match its own scan.

export interface Violation {
  /** Key of the offending file, as given in the input map. */
  file: string;
  kind: "banned-string" | "forbidden-import";
  /** The banned string, or the import specifier. */
  detail: string;
}

export const DEMO_FOLDER = "demo" + "-harness";
export const DEMO_ALARM_PREFIX = "sirenus" + "-page-";
export const BANNED_STRINGS: readonly string[] = [DEMO_FOLDER, DEMO_ALARM_PREFIX];

export const SCANNED_EXTENSIONS: readonly string[] = [
  ".ts",
  ".mts",
  ".mjs",
  ".js",
  ".json",
  ".md",
  ".yml",
  ".yaml",
];

const IMPORT_EXTENSIONS: readonly string[] = [".ts", ".mts", ".mjs", ".js"];

// Matches `from "x"`, `import "x"`, `import("x")` and `require("x")`.
const SPECIFIER_PATTERN = /\b(?:from|import|require)\s*\(?\s*(['"`])([^'"`\r\n]+)\1/g;

function hasExtension(file: string, extensions: readonly string[]): boolean {
  const lower = file.toLowerCase();
  return extensions.some((ext) => lower.endsWith(ext));
}

function isUnder(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder + sep);
}

/**
 * Scans a map of file path -> file text. Keys are absolute paths, or paths
 * relative to `repoRoot`. Returns one violation per banned string and per
 * forbidden import, each naming the file.
 */
export function findViolations(
  files: ReadonlyMap<string, string>,
  repoRoot: string,
): Violation[] {
  const root = resolve(repoRoot);
  const forbiddenFolders = [resolve(root, DEMO_FOLDER), resolve(root, "infra")];
  const violations: Violation[] = [];

  for (const [file, text] of files) {
    if (!hasExtension(file, SCANNED_EXTENSIONS)) continue;

    for (const banned of BANNED_STRINGS) {
      if (text.includes(banned)) {
        violations.push({ file, kind: "banned-string", detail: banned });
      }
    }

    if (!hasExtension(file, IMPORT_EXTENSIONS)) continue;

    const absolute = isAbsolute(file) ? file : resolve(root, file);
    const folder = dirname(absolute);
    for (const match of text.matchAll(SPECIFIER_PATTERN)) {
      const specifier = match[2];
      if (specifier === undefined) continue;
      if (!specifier.startsWith("./") && !specifier.startsWith("../") && specifier !== "." && specifier !== "..") {
        continue;
      }
      const target = resolve(folder, specifier);
      if (forbiddenFolders.some((forbidden) => isUnder(target, forbidden))) {
        violations.push({ file, kind: "forbidden-import", detail: specifier });
      }
    }
  }

  return violations;
}
