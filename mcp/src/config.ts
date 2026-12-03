import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Raised for a missing outputs file or key. The message names it and never holds anything else. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type CallMode = "stub" | "real";

const here = dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUTPUTS = resolve(here, "../../infra/outputs/core.json");

/** `SIRENUS_OUTPUTS` wins; otherwise `infra/outputs/core.json` of this repo, whatever the cwd. */
export function outputsPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env["SIRENUS_OUTPUTS"];
  return override ? resolve(override) : DEFAULT_OUTPUTS;
}

export type Outputs = Readonly<Record<string, unknown>>;

export type OutputsLoader = () => Outputs;

export function fileOutputsLoader(path: string = outputsPath()): OutputsLoader {
  return () => {
    let raw: string;
    try {
      raw = readFileSync(path, "utf8");
    } catch {
      throw new ConfigError(`outputs file not found or unreadable: ${path}`);
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      return parsed as Outputs;
    } catch {
      throw new ConfigError(`outputs file is not a JSON object: ${path}`);
    }
  };
}

/** Returns the string values for `keys`, or throws a ConfigError naming the first missing one. */
export function requireStrings<K extends string>(outputs: Outputs, keys: readonly K[]): Record<K, string> {
  const result = {} as Record<K, string>;
  for (const key of keys) {
    const value = outputs[key];
    if (typeof value !== "string" || value === "") {
      throw new ConfigError(`missing key in core outputs: ${key}`);
    }
    result[key] = value;
  }
  return result;
}

/** `real` only when the file says so; anything else is treated as not placing real calls. */
export function callMode(outputs: Outputs): CallMode | undefined {
  const value = outputs["call_mode"];
  return value === "real" || value === "stub" ? value : undefined;
}
