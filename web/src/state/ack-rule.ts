/**
 * Ack button rule (design "Ack", 11.1, 11.4, 11.11). Pure, no I/O.
 * The button follows the timeline, never the HTTP reply: it shows while the
 * incident is open and no `acked` event is held. An `unacknowledged` event
 * does not hide it, because the engine still accepts that ack.
 */
import type { IncidentStatus } from './incident-store';

export function showAckButton(
  status: IncidentStatus,
  events: readonly { readonly type: string }[],
): boolean {
  return status === 'open' && !events.some((e) => e.type === 'acked');
}
