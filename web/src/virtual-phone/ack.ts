/**
 * Phone_Relay ack request and result mapping (virtual-phone design "Phone_Relay", 5.6, 5.7, 8.5, 8.6).
 * One call to the existing Ack client with `channel` `phone` and the Incident_Id only; no retry.
 */
import type { DataSource } from "../data/data-source";

export type PhoneAckResult = "acked" | "already_acked" | "not_waiting" | "error";

/**
 * Shorter than the phone's ack-wait timer (10 s, phone-machine TIMER_MS) so the relay's answer, even
 * `error`, always reaches the phone before the phone gives up on its own.
 */
export const ACK_TIMEOUT_MS = 8_000;

/** The three known answers map to themselves; anything else is `error` (5.6, 5.7). */
export function mapAckResult(outcome: unknown): PhoneAckResult {
  if (typeof outcome !== "object" || outcome === null) return "error";
  const result = (outcome as { result?: unknown }).result;
  return result === "acked" || result === "already_acked" || result === "not_waiting" ? result : "error";
}

/** Sends the phone ack. A rejection, a throw or no answer within the timeout gives `error` (8.6). */
export async function sendPhoneAck(
  source: Pick<DataSource, "ack">,
  incidentId: string,
  timeoutMs: number = ACK_TIMEOUT_MS,
): Promise<PhoneAckResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"error">((resolve) => {
    timer = setTimeout(() => resolve("error"), timeoutMs);
  });
  try {
    const answer = source.ack({ incidentId, channel: "phone" }).then(mapAckResult, (): "error" => "error");
    return await Promise.race([answer, timeout]);
  } catch {
    return "error";
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
