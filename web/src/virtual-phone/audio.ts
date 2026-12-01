/**
 * Phone_Relay audio request (virtual-phone design "Phone_Relay", 8.3, 8.4). Fetches the Call_Audio
 * from the Audio_Url of the Drill_Config with the session token. The HTTP API has already decoded
 * the base64 body, so the bytes are read raw with `arrayBuffer()`; nothing is decoded here.
 */
import type { Tier } from "../data/data-source";

export type AudioOutcome =
  | { readonly ok: true; readonly bytes: ArrayBuffer; readonly mime: string }
  | { readonly ok: false };

export interface AudioRequestOptions {
  readonly audioUrl: string;
  readonly getAccessToken: () => string | null;
  readonly fetchFn?: typeof fetch;
}

export async function requestCallAudio(
  options: AudioRequestOptions,
  incidentId: string,
  tier: Tier,
): Promise<AudioOutcome> {
  const fetchFn = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const base = options.audioUrl.replace(/\/+$/, "");
  const headers: Record<string, string> = { accept: "audio/mpeg" };
  const token = options.getAccessToken();
  if (token !== null) headers["authorization"] = `Bearer ${token}`;
  try {
    const res = await fetchFn(`${base}/${encodeURIComponent(incidentId)}/${tier}`, {
      method: "GET",
      headers,
    });
    if (!res.ok) return { ok: false };
    const bytes = await res.arrayBuffer();
    if (bytes.byteLength === 0) return { ok: false };
    return { ok: true, bytes, mime: res.headers.get("content-type") ?? "audio/mpeg" };
  } catch {
    return { ok: false };
  }
}
