/**
 * Call_Event of the Phone_Channel (design "Phone_Channel messages") and the pure rules the
 * Phone_Relay applies to timeline events: the forwarding filter (7.6) and Current_Call (12.1, 12.2).
 * Imports nothing from `web/virtual/`; the seam is the message shape pinned by the example files.
 */
import type { Tier, TimelineEvent } from "../data/data-source";

export const CALL_EVENT_TYPES = ["call_requested", "acked", "escalated", "unacknowledged", "closed"] as const;
export type CallEventType = (typeof CALL_EVENT_TYPES)[number];

/** Fields of a Call_Event without `kind`; it is also the `call` of a `hello-reply`. */
export interface CallEventFields {
  readonly type: CallEventType;
  readonly incidentId: string;
  readonly at: string;
  readonly tier?: Tier;
  readonly name?: string;
  readonly role?: string;
}

export interface CallEventMessage extends CallEventFields {
  readonly kind: "call-event";
}

/** Types that end a call (12.1); `call_requested` starts one. */
const END_TYPES: ReadonlySet<string> = new Set(["acked", "escalated", "unacknowledged", "closed"]);

type CallTimelineEvent = Extract<TimelineEvent, { type: CallEventType }>;

export function isCallTimelineEvent(event: TimelineEvent): event is CallTimelineEvent {
  return (CALL_EVENT_TYPES as readonly string[]).includes(event.type);
}

/** The phone parser rejects empty or non-string `name`/`role`, so they are written only when non-empty. */
function nonEmpty<K extends "name" | "role">(key: K, value: unknown): { [P in K]?: string } {
  return typeof value === "string" && value !== "" ? ({ [key]: value } as { [P in K]?: string }) : {};
}

/** Only the listed fields leave the Control_Room (8.9): no `seq`, no `channel`, no source data. */
export function toCallEventFields(event: CallTimelineEvent): CallEventFields {
  const base = { type: event.type, incidentId: event.incidentId, at: event.at };
  switch (event.type) {
    case "call_requested":
    case "acked":
      return { ...base, tier: event.tier, ...nonEmpty("name", event.name), ...nonEmpty("role", event.role) };
    case "escalated":
    case "unacknowledged":
      return { ...base, tier: event.tier };
    case "closed":
      return base;
  }
}

/**
 * Forwarding filter (7.6): passes the five types, each once per Incident_Id and `seq`,
 * so a Socket reconnect that resends events does not resend them to the phone.
 */
export function createForwardFilter(): (event: TimelineEvent) => CallEventMessage | undefined {
  const seen = new Set<string>();
  return (event) => {
    if (!isCallTimelineEvent(event)) return undefined;
    const key = `${event.incidentId}\u0000${event.seq}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    return { kind: "call-event", ...toCallEventFields(event) };
  };
}

/**
 * Current_Call (12.1, 12.2): over the timelines of open Incidents, the latest `call_requested`
 * with no later `acked`, `escalated`, `unacknowledged` or `closed` in its own timeline, else none.
 * "Later" is by `seq`; among Incidents the latest by `at` wins, and a tie keeps the earlier timeline.
 */
export function deriveCurrentCall(timelines: Iterable<readonly TimelineEvent[]>): CallEventFields | undefined {
  let best: CallTimelineEvent | undefined;
  for (const timeline of timelines) {
    let call: CallTimelineEvent | undefined;
    for (const event of timeline) {
      if (event.type === "call_requested" && (call === undefined || event.seq > call.seq)) call = event;
    }
    if (call === undefined) continue;
    const ended = timeline.some((e) => END_TYPES.has(e.type) && e.seq > call.seq);
    if (ended) continue;
    if (best === undefined || Date.parse(call.at) > Date.parse(best.at)) best = call;
  }
  return best === undefined ? undefined : toCallEventFields(best);
}
