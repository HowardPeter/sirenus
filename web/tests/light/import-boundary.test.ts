// Feature: virtual-light, import boundary (10.2).
// web/src/ never imports web/virtual/, and web/virtual/ never imports web/src/.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const srcRoot = path.join(webRoot, "src");
const virtualRoot = path.join(webRoot, "virtual");

type Side = "src" | "virtual";
const roots: Record<Side, string> = { src: srcRoot, virtual: virtualRoot };
const other: Record<Side, Side> = { src: "virtual", virtual: "src" };

const SOURCE_EXT = /\.(?:[cm]?[jt]sx?)$/;

function listSources(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...listSources(full));
    else if (SOURCE_EXT.test(name)) out.push(full);
  }
  return out;
}

// Static imports, side-effect imports, re-exports, dynamic import() and require().
const SPECIFIER_PATTERNS = [
  /\b(?:import|export)\s+(?:type\s+)?[^'"`;]*?\bfrom\s*['"]([^'"]+)['"]/g,
  /\bimport\s*['"]([^'"]+)['"]/g,
  /\bimport\s*\(\s*['"]([^'"]+)['"]/g,
  /\brequire\s*\(\s*['"]([^'"]+)['"]/g,
  /\bnew\s+URL\s*\(\s*['"]([^'"]+)['"]\s*,\s*import\.meta\.url/g,
];

export function findSpecifiers(code: string): string[] {
  const found = new Set<string>();
  for (const pattern of SPECIFIER_PATTERNS) {
    for (const m of code.matchAll(pattern)) if (m[1]) found.add(m[1]);
  }
  return [...found];
}

function inside(file: string, root: string): boolean {
  const rel = path.relative(root, file);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

// Alias prefixes ("@/x", "~/x", "#x", "src/x") have no configured target in
// tsconfig or vite; they are read as pointing at the web/src root.
const ALIAS = /^(?:@|~)\/|^#|^(?:\/)?(?:web\/)?(?:src|virtual)(?:\/|$)/;

/** Returns the side a specifier reaches into, or null when it stays out of both. */
export function resolveSide(specifier: string, fromFile: string): Side | null {
  let target: string | null = null;
  if (specifier.startsWith(".")) {
    target = path.resolve(path.dirname(fromFile), specifier);
  } else if (specifier.startsWith("/") || specifier.startsWith("file:")) {
    const p = specifier.replace(/^file:\/\//, "");
    target = p.startsWith(webRoot) ? p : path.join(webRoot, p);
  } else if (ALIAS.test(specifier)) {
    const bare = specifier.replace(/^(?:(?:@|~)\/|#\/?)/, "").replace(/^(?:web\/)?/, "");
    target = bare.startsWith("virtual/") || bare === "virtual" ? path.join(webRoot, bare) : path.join(srcRoot, bare.replace(/^src\/?/, ""));
  }
  if (target === null) return null;
  if (inside(target, srcRoot) || target === srcRoot) return "src";
  if (inside(target, virtualRoot) || target === virtualRoot) return "virtual";
  return null;
}

export function violations(side: Side): string[] {
  const bad: string[] = [];
  for (const file of listSources(roots[side])) {
    for (const spec of findSpecifiers(readFileSync(file, "utf8"))) {
      if (resolveSide(spec, file) === other[side]) {
        bad.push(`${path.relative(webRoot, file)} imports "${spec}"`);
      }
    }
  }
  return bad;
}

describe("import boundary between web/src and web/virtual (10.2)", () => {
  it("scans some files in web/src", () => {
    expect(listSources(srcRoot).length).toBeGreaterThan(0);
  });

  it("web/src never imports web/virtual", () => {
    expect(violations("src")).toEqual([]);
  });

  it("web/virtual never imports web/src", () => {
    expect(violations("virtual")).toEqual([]);
  });

  it("detects relative, absolute, alias, dynamic and re-export imports across the line", () => {
    const fromSrc = path.join(srcRoot, "light", "x.ts");
    const fromVirtual = path.join(virtualRoot, "beacon", "x.ts");
    expect(resolveSide("../../virtual/beacon/main", fromSrc)).toBe("virtual");
    expect(resolveSide("../../src/light/types", fromVirtual)).toBe("src");
    expect(resolveSide("@/light/types", fromVirtual)).toBe("src");
    expect(resolveSide("/src/light/types", fromVirtual)).toBe("src");
    expect(resolveSide("/virtual/beacon/index.html", fromSrc)).toBe("virtual");
    expect(resolveSide("./sibling", fromSrc)).toBe("src");
    expect(resolveSide("react", fromSrc)).toBeNull();
    const code = [
      `import a from "../../virtual/a";`,
      `import type { B } from '../../virtual/b'`,
      `import "../../virtual/c";`,
      `export { d } from "../../virtual/d";`,
      `const e = await import("../../virtual/e");`,
      `import {\n  f,\n  g,\n} from "../../virtual/f";`,
    ].join("\n");
    expect(findSpecifiers(code).sort()).toEqual(
      ["../../virtual/a", "../../virtual/b", "../../virtual/c", "../../virtual/d", "../../virtual/e", "../../virtual/f"].sort(),
    );
  });
});
