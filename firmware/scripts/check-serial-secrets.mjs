// Fails if a Serial statement in src/ references a secrets macro (6.4).
// Run from firmware/: node scripts/check-serial-secrets.mjs
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MACROS = [
  "WIFI_SSID",
  "WIFI_PASSWORD",
  "IOT_ENDPOINT",
  "THING_NAME",
  "DEVICE_CERT_PEM",
  "DEVICE_KEY_PEM",
  "ROOT_CA_PEM",
];
const SRC_DIR = "src";
const SOURCE_EXT = /\.(c|cc|cpp|h|hpp|ino)$/;

// Blank out comments and string/char literal contents, keeping length and
// newlines so offsets and line numbers stay valid.
function stripNoise(text) {
  const out = text.split("");
  const blank = (i) => {
    if (out[i] !== "\n") out[i] = " ";
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    const n = text[i + 1];
    if (c === "/" && n === "/") {
      while (i < text.length && text[i] !== "\n") blank(i++);
    } else if (c === "/" && n === "*") {
      blank(i++);
      blank(i++);
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) blank(i++);
      if (i < text.length) {
        blank(i++);
        blank(i++);
      }
    } else if (c === "R" && n === '"') {
      // Raw string literal: R"delim( ... )delim"
      const open = text.indexOf("(", i);
      const delim = text.slice(i + 2, open);
      const close = text.indexOf(`)${delim}"`, open);
      const end = close === -1 ? text.length : close + delim.length + 2;
      for (let k = i + 2; k < end - 1; k++) blank(k);
      i = end;
    } else if (c === '"' || c === "'") {
      i++;
      while (i < text.length && text[i] !== c && text[i] !== "\n") {
        if (text[i] === "\\") blank(i++);
        blank(i++);
      }
      i++;
    } else {
      i++;
    }
  }
  return out.join("");
}

function lineOf(text, offset) {
  let line = 1;
  for (let i = 0; i < offset; i++) if (text[i] === "\n") line++;
  return line;
}

function walk(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(join(dir, e.name)) : SOURCE_EXT.test(e.name) ? [join(dir, e.name)] : [],
  );
}

const macroRe = new RegExp(`\\b(${MACROS.join("|")})\\b`);
const violations = [];
let files;
try {
  files = walk(SRC_DIR);
} catch {
  console.error(`check-serial-secrets: cannot read ${SRC_DIR}/ (run from firmware/)`);
  process.exit(2);
}

for (const file of files) {
  const raw = readFileSync(file, "utf8");
  const clean = stripNoise(raw);
  const serialRe = /\bSerial\d*\b/g;
  let m;
  while ((m = serialRe.exec(clean))) {
    // A statement runs to the next ';' outside parentheses, so multi-line
    // calls and chained prints are covered.
    let depth = 0;
    let end = m.index;
    for (; end < clean.length; end++) {
      const ch = clean[end];
      if (ch === "(") depth++;
      else if (ch === ")") depth--;
      else if (ch === ";" && depth <= 0) break;
    }
    const stmt = clean.slice(m.index, end);
    const hit = macroRe.exec(stmt);
    if (hit) {
      violations.push(`${file}:${lineOf(raw, m.index + hit.index)}: Serial statement references ${hit[1]}`);
    }
    serialRe.lastIndex = Math.max(end, m.index + 1);
  }
}

if (violations.length > 0) {
  console.error(violations.join("\n"));
  process.exit(1);
}
console.log(`check-serial-secrets: ok (${files.length} files scanned)`);
