/**
 * Drill discovery (requirements 1.1 to 1.4, 1.7). Reads the optional `/drill.json` once.
 * Never throws and never shows an error: any failure, a non-JSON reply (CloudFront answers a
 * missing file with the SPA page and status 200) or a missing or non-https `drillApiUrl` is `off`.
 * The file is public static content, so the request carries no token.
 */

export const DRILL_CONFIG_PATH = "/drill.json";

export type DrillConfigState =
  | { readonly status: "off" }
  | {
      readonly status: "on";
      readonly drillApiUrl: string;
      readonly callMode: unknown;
      /** Present only when the file carries a valid https value (virtual-phone 2.2, 10.8). */
      readonly operatorAudioUrl?: string;
    };

const OFF: DrillConfigState = { status: "off" };

function isHttps(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname !== "";
  } catch {
    return false;
  }
}

/** Pure parse of the file text. `callMode` is kept as read; `callNotice` maps unknown values (1.7). */
export function parseDrillConfig(text: string): DrillConfigState {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return OFF;
  }
  if (typeof json !== "object" || json === null || Array.isArray(json)) return OFF;
  const record = json as Record<string, unknown>;
  if (!isHttps(record.drillApiUrl)) return OFF;
  // A missing or invalid `operatorAudioUrl` only means "phone unavailable"; the drill stays on.
  const base = { status: "on", drillApiUrl: record.drillApiUrl, callMode: record.callMode } as const;
  return isHttps(record.operatorAudioUrl) ? { ...base, operatorAudioUrl: record.operatorAudioUrl } : base;
}

/** One request, no retry (1.1). */
export async function loadDrillConfig(
  fetchFn: typeof fetch = (...args) => fetch(...args),
): Promise<DrillConfigState> {
  try {
    const res = await fetchFn(DRILL_CONFIG_PATH, { headers: { accept: "application/json" } });
    if (!res.ok) return OFF;
    return parseDrillConfig(await res.text());
  } catch {
    return OFF;
  }
}
