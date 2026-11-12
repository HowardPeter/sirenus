import type { IncidentEventV0 } from "../../contracts/incident-event/v0/types";
import { logWarn } from "../shared/log";
import type { Signer } from "./signer";

export type FetchLike = (
  input: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: string;
    redirect: "manual";
    signal: AbortSignal;
  },
) => Promise<Pick<Response, "status" | "text"> & { body?: { cancel(): Promise<void> } | null }>;

export type Delay = (ms: number) => Promise<void>;

export type FailureReason = `http_${number}` | "timeout" | "network_error" | "signing_error";

export type SendOutcome =
  | { kind: "sent"; status: number; attempts: number }
  | { kind: "rejected"; status: number; body: string; attempts: number }
  | { kind: "failed"; reason: FailureReason; attempts: number };

export interface SenderDeps {
  readonly url: string;
  readonly signer: Signer;
  readonly fetchImpl: FetchLike;
  readonly delay: Delay;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly timeoutMs?: number;
}

export interface Sender {
  send(event: IncidentEventV0): Promise<SendOutcome>;
}

const DEFAULT_MAX_ATTEMPTS = 2;
const DEFAULT_RETRY_DELAY_MS = 1000;
const DEFAULT_TIMEOUT_MS = 5000;
const MAX_REJECTION_BODY = 500;

/** Pure classification of one HTTP status. */
export function classifyStatus(status: number): "success" | "retryable" | "permanent" {
  if (status >= 200 && status <= 299) return "success";
  if (status === 400 || status === 413) return "permanent";
  if (status >= 400 && status <= 599) return "retryable";
  return "permanent";
}

/** Releases an unread response body. Never throws. */
async function discard(res: { body?: { cancel(): Promise<void> } | null }): Promise<void> {
  try {
    await res.body?.cancel();
  } catch {
    // ignored: nothing useful to do with a failed cancel
  }
}

/** Cuts to at most 500 UTF-16 units without leaving half a surrogate pair. */
function cutBody(text: string): string {
  if (text.length <= MAX_REJECTION_BODY) return text;
  let cut = text.slice(0, MAX_REJECTION_BODY);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

function isTimeout(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === "TimeoutError" || name === "AbortError";
}

export function createSender(deps: SenderDeps): Sender {
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const retryDelayMs = deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  async function send(event: IncidentEventV0): Promise<SendOutcome> {
    // Serialized once: every attempt sends byte-identical content.
    const body = JSON.stringify(event);
    let attempt = 0;
    let reason: FailureReason = "network_error";

    while (attempt < maxAttempts) {
      attempt += 1;
      let failure: FailureReason | undefined;

      let signed: Readonly<Record<string, string>> | undefined;
      try {
        signed = await deps.signer({ url: new URL(deps.url), body });
      } catch {
        failure = "signing_error";
      }

      if (failure === undefined && signed !== undefined) {
        const headers: Record<string, string> = {};
        for (const [name, value] of Object.entries(signed)) {
          if (name.toLowerCase() !== "content-type") headers[name] = value;
        }
        headers["content-type"] = "application/json";

        // Created after signing so slow credential resolution is not charged to the request budget.
        const signal = AbortSignal.timeout(timeoutMs);
        try {
          const res = await deps.fetchImpl(deps.url, {
            method: "POST",
            headers,
            body,
            redirect: "manual",
            signal,
          });
          const cls = classifyStatus(res.status);
          if (cls === "success") {
            await discard(res);
            return { kind: "sent", status: res.status, attempts: attempt };
          }
          if (cls === "permanent") {
            let text = "";
            try {
              text = await res.text();
            } catch {
              text = "";
            }
            return { kind: "rejected", status: res.status, body: cutBody(text), attempts: attempt };
          }
          await discard(res);
          failure = `http_${res.status}`;
        } catch (error) {
          failure = isTimeout(error) ? "timeout" : "network_error";
        }
      }

      reason = failure ?? "network_error";
      if (attempt < maxAttempts) {
        logWarn("incident_event_retry", { eventId: event.eventId, attempt, reason });
        await deps.delay(retryDelayMs);
      }
    }

    return { kind: "failed", reason, attempts: attempt };
  }

  return { send };
}
