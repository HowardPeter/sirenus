import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

/** contracts/incident-event/v0/examples, resolved from services/tests/support. */
export const EXAMPLES_DIR = join(HERE, "..", "..", "..", "contracts", "incident-event", "v0", "examples");

export interface ContractExample {
  /** File name, for example `cloudwatch-open.json`. */
  name: string;
  /** Absolute path of the file. */
  path: string;
  /** Raw file text. */
  text: string;
  /** Parsed JSON content. */
  value: unknown;
}

/**
 * Read every `.json` file of the `valid` or `invalid` example folder at call
 * time, sorted by name, so a new example file is covered without a test edit.
 */
export function readContractExamples(kind: "valid" | "invalid"): ContractExample[] {
  const dir = join(EXAMPLES_DIR, kind);
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      const path = join(dir, name);
      const text = readFileSync(path, "utf8");
      return { name, path, text, value: JSON.parse(text) as unknown };
    });
}

export const readValidExamples = (): ContractExample[] => readContractExamples("valid");
export const readInvalidExamples = (): ContractExample[] => readContractExamples("invalid");
