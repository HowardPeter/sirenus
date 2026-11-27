/**
 * Runtime configuration loader (requirements 2.1 to 2.4).
 * Reads `/config.json` once, before any other request. A missing or invalid
 * file gives the `error` state, which the shell shows as the single
 * configuration error screen. Both Tier_Wait values come from the file.
 */

export interface WebConfig {
  region: string;
  apiUrl: string;
  wsUrl: string;
  userPoolId: string;
  userPoolClientId: string;
  cognitoDomain: string;
  tier1WaitSeconds: number;
  tier2WaitSeconds: number;
}

export type ConfigErrorReason = "missing" | "not_json" | "invalid";

export type ConfigState =
  | { status: "ready"; config: WebConfig }
  | { status: "error"; reason: ConfigErrorReason };

export const CONFIG_PATH = "/config.json";

const STRING_KEYS = [
  "region",
  "apiUrl",
  "wsUrl",
  "userPoolId",
  "userPoolClientId",
  "cognitoDomain",
] as const;

const NUMBER_KEYS = ["tier1WaitSeconds", "tier2WaitSeconds"] as const;

/** Pure check of a parsed value. Returns the config (known keys only) or null. */
export function parseConfig(raw: unknown): WebConfig | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const out: Record<string, string | number> = {};
  for (const key of STRING_KEYS) {
    const v = obj[key];
    if (typeof v !== "string" || v.trim() === "") return null;
    out[key] = v.trim();
  }
  for (const key of NUMBER_KEYS) {
    const v = obj[key];
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return null;
    out[key] = v;
  }
  return out as unknown as WebConfig;
}

/**
 * Loads the config. The only request it makes is the config fetch itself.
 * Never throws; every failure maps to the `error` state.
 */
export async function loadConfig(fetchFn: typeof fetch = (...a) => fetch(...a)): Promise<ConfigState> {
  let res: Response;
  try {
    res = await fetchFn(CONFIG_PATH, { cache: "no-store" });
  } catch {
    return { status: "error", reason: "missing" };
  }
  if (!res.ok) return { status: "error", reason: "missing" };

  let body: unknown;
  try {
    body = JSON.parse(await res.text());
  } catch {
    // Dev servers may answer an HTML fallback page for an absent file.
    return { status: "error", reason: "not_json" };
  }
  const config = parseConfig(body);
  if (!config) return { status: "error", reason: "invalid" };
  return { status: "ready", config };
}
