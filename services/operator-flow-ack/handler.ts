// Flow_Lambda: Connect calls it on key 1; it posts one IAM-signed phone ack to the Ack API.
// Spec: voice-operator requirements 5.1 to 5.5, 5.8; design "Flow_Lambda".
import { systemClock, type Clock } from "../shared/call-budget";
import { logInfo, logWarn } from "../shared/log";
import type { Signer } from "../shared/signer";

export type FlowResult = "acked" | "not_waiting" | "failed";

export interface FlowAckResponse {
  readonly result: FlowResult;
}

export type AckFetch = (
  input: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    redirect: "manual";
    signal: AbortSignal;
  },
) => Promise<{ status: number; text(): Promise<string> }>;

export interface FlowAckDeps {
  readonly ackUrl: string;
  readonly signer: Signer;
  readonly fetchImpl: AckFetch;
  readonly clock?: Clock;
}

/** Whole-handler deadline, below the flow's 5 s Lambda limit (5.5). */
export const DEADLINE_MS = 4000;
/** A retry starts only when at least this much time is left. */
export const MIN_RETRY_LEFT_MS = 1500;
const RETRY_PAUSE_MS = 200;
const INCIDENT_ID = /^[A-Za-z0-9_-]{1,80}$/;

class DeadlineError extends Error {
  constructor() {
    super("deadline");
    this.name = "DeadlineExceeded";
  }
}

type Attempt =
  | { kind: "answer"; status: number; result: string | undefined }
  | { kind: "error"; code: string };

interface Outcome {
  readonly result: FlowResult;
  readonly status?: number;
  readonly errorCode?: string;
}

/** Reads `incidentId` and `tier` from the flow's Lambda parameters (`Details.Parameters`). Anything absent or malformed gives undefined. */
function readAttributes(event: unknown): { incidentId: string; tier: 1 | 2 } | undefined {
  const attrs = (event as { Details?: { Parameters?: unknown } } | null | undefined)?.Details?.Parameters;
  if (typeof attrs !== "object" || attrs === null) return undefined;
  const { incidentId, tier } = attrs as Record<string, unknown>;
  if (typeof incidentId !== "string" || !INCIDENT_ID.test(incidentId)) return undefined;
  if (tier !== "1" && tier !== "2") return undefined;
  return { incidentId, tier: tier === "1" ? 1 : 2 };
}

/** Maps one Ack API answer to the flow result (5.2 to 5.4). */
export function mapAnswer(status: number, result: string | undefined): FlowResult {
  if (status === 200 && (result === "acked" || result === "already_acked")) return "acked";
  if (status === 409 && result === "not_waiting") return "not_waiting";
  return "failed";
}

function errorName(err: unknown): string {
  return err instanceof Error && err.name ? err.name : "UnknownError";
}

function parseResult(text: string): string | undefined {
  try {
    const value: unknown = JSON.parse(text);
    const result = (value as { result?: unknown } | null)?.result;
    return typeof result === "string" ? result : undefined;
  } catch {
    return undefined;
  }
}

export function createFlowAckHandler(deps: FlowAckDeps): (event: unknown) => Promise<FlowAckResponse> {
  const clock = deps.clock ?? systemClock;

  async function attemptOnce(body: string, left: number): Promise<Attempt> {
    try {
      const signed = await deps.signer({ url: new URL(deps.ackUrl), body });
      const headers: Record<string, string> = {};
      for (const [name, value] of Object.entries(signed)) {
        if (name.toLowerCase() !== "content-type") headers[name] = value;
      }
      headers["content-type"] = "application/json";
      const res = await deps.fetchImpl(deps.ackUrl, {
        method: "POST",
        headers,
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(Math.max(1, left)),
      });
      let text = "";
      try {
        text = await res.text();
      } catch {
        text = "";
      }
      return { kind: "answer", status: res.status, result: parseResult(text) };
    } catch (err) {
      return { kind: "error", code: errorName(err) };
    }
  }

  async function post(incidentId: string, body: string, end: number): Promise<Outcome> {
    let last: Attempt = { kind: "error", code: "UnknownError" };
    for (let n = 1; n <= 2; n++) {
      last = await attemptOnce(body, end - clock.now());
      const retryable = last.kind === "error" || last.status >= 500;
      if (!retryable || n === 2 || end - clock.now() < MIN_RETRY_LEFT_MS) break;
      logWarn("flow_ack_failed", {
        incidentId,
        ...(last.kind === "answer" ? { status: last.status } : { errorCode: last.code }),
      });
      await clock.sleep(RETRY_PAUSE_MS);
    }
    return last.kind === "answer"
      ? { result: mapAnswer(last.status, last.result), status: last.status }
      : { result: "failed", errorCode: last.code };
  }

  return async (event) => {
    const end = clock.now() + DEADLINE_MS;
    const attrs = readAttributes(event);
    if (attrs === undefined) {
      logWarn("flow_ack_failed", { errorCode: "BadAttributes" });
      logInfo("flow_ack_result", { result: "failed" });
      return { result: "failed" };
    }
    const { incidentId, tier } = attrs;
    const body = JSON.stringify({ incidentId, channel: "phone", tier });

    const timer = clock.sleep(DEADLINE_MS).then((): never => {
      throw new DeadlineError();
    });
    timer.catch(() => undefined);

    let outcome: Outcome;
    try {
      outcome = await Promise.race([post(incidentId, body, end), timer]);
    } catch (err) {
      outcome = { result: "failed", errorCode: errorName(err) };
    }

    if (outcome.result === "failed") {
      logWarn("flow_ack_failed", {
        incidentId,
        ...(outcome.status !== undefined ? { status: outcome.status } : { errorCode: outcome.errorCode }),
      });
    }
    logInfo("flow_ack_result", { incidentId, result: outcome.result });
    return { result: outcome.result };
  };
}
