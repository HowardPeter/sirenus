/**
 * Live DrillSource on the Drill_API (design "Wire layer", requirements 9.3, 9.4, 9.5, 9.8).
 * Requests carry the session access token like the live incident source. A 401 asks for one
 * token renewal and retries the request once. A failed renewal is `unauthorized` (the session shows
 * its sign-in notice); a second 401, a 403, a network failure and a wrong-shaped reply are `server`
 * errors. Nothing here throws. The provider passes `session.renew` as `renewToken`.
 */
import type { Session } from "../../auth/session";
import type { DrillError, DrillResult, DrillRun, DrillScenario, DrillSource } from "../drill-source";
import {
  decodeRun,
  decodeRuns,
  decodeScenarios,
  mapDrillError,
  SERVER_ERROR,
} from "./drill-wire";

export const DRILL_ROUTES = "/v0/web/drills";

/** A 401 whose renewal failed; the session shows the sign-in notice, the drill shows no alert (9.8). */
const UNAUTHORIZED_ERROR: DrillError = { kind: "unauthorized" };

export interface LiveDrillSourceOptions {
  /** Base URL from Drill_Config (`drillApiUrl`). */
  readonly drillApiUrl: string;
  readonly session: Pick<Session, "getAccessToken">;
  /**
   * Asks the session to renew the access token once (`control-room-ui` 1.3). Resolves true when a
   * new token is available through `session.getAccessToken`. Without it a 401 is not retried.
   */
  readonly renewToken?: () => Promise<boolean>;
  readonly fetchFn?: typeof fetch;
}

type Raw = { readonly status: number; readonly body: unknown } | { readonly network: true };

export function createLiveDrillSource(options: LiveDrillSourceOptions): DrillSource {
  const fetchFn = options.fetchFn ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const base = options.drillApiUrl.replace(/\/+$/, "");

  async function once(path: string, method: "GET" | "POST", body: unknown): Promise<Raw> {
    const token = options.session.getAccessToken();
    const headers: Record<string, string> = { accept: "application/json" };
    if (token !== null) headers["authorization"] = `Bearer ${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    try {
      const res = await fetchFn(`${base}${path}`, {
        method,
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      let parsed: unknown;
      try {
        parsed = JSON.parse(await res.text());
      } catch {
        parsed = undefined;
      }
      return { status: res.status, body: parsed };
    } catch {
      return { network: true };
    }
  }

  async function renewed(): Promise<boolean> {
    if (options.renewToken === undefined) return false;
    try {
      return await options.renewToken();
    } catch {
      return false;
    }
  }

  async function request<T>(
    path: string,
    method: "GET" | "POST",
    body: unknown,
    decode: (body: unknown) => DrillResult<T>,
  ): Promise<DrillResult<T>> {
    let raw = await once(path, method, body);
    if (!("network" in raw) && raw.status === 401) {
      if (!(await renewed())) return { ok: false, error: UNAUTHORIZED_ERROR };
      raw = await once(path, method, body);
      if (!("network" in raw) && raw.status === 401) return { ok: false, error: SERVER_ERROR };
    }
    if ("network" in raw) return { ok: false, error: SERVER_ERROR };
    if (raw.status < 200 || raw.status >= 300) return { ok: false, error: mapDrillError(raw.status, raw.body) };
    return decode(raw.body);
  }

  // Intro audio: binary, so not through `request`. One renewal on a 401, like `request`; any
  // other failure gives undefined and never throws.
  async function introOnce(path: string): Promise<Response | undefined> {
    const token = options.session.getAccessToken();
    const headers: Record<string, string> = { accept: "audio/mpeg" };
    if (token !== null) headers["authorization"] = `Bearer ${token}`;
    try {
      return await fetchFn(`${base}${path}`, { method: "GET", headers });
    } catch {
      return undefined;
    }
  }

  async function introAudio(scenarioId: string): Promise<Blob | undefined> {
    const path = `${DRILL_ROUTES}/scenarios/${encodeURIComponent(scenarioId)}/intro`;
    let res = await introOnce(path);
    if (res?.status === 401 && (await renewed())) res = await introOnce(path);
    if (res === undefined || res.status < 200 || res.status >= 300) return undefined;
    try {
      const blob = await res.blob();
      return blob.size > 0 ? blob : undefined;
    } catch {
      return undefined;
    }
  }

  return {
    introAudio,
    listScenarios: (): Promise<DrillResult<readonly DrillScenario[]>> =>
      request(`${DRILL_ROUTES}/scenarios`, "GET", undefined, decodeScenarios),
    listRuns: (query): Promise<DrillResult<readonly DrillRun[]>> =>
      request(`${DRILL_ROUTES}?limit=${encodeURIComponent(String(query.limit))}`, "GET", undefined, decodeRuns),
    start: (scenarioId): Promise<DrillResult<DrillRun>> =>
      request(DRILL_ROUTES, "POST", { scenarioId }, decodeRun),
    end: (runId): Promise<DrillResult<DrillRun>> =>
      request(`${DRILL_ROUTES}/${encodeURIComponent(runId)}/end`, "POST", undefined, decodeRun),
  };
}
