/**
 * The Data_Source seam (design "Data_Source seam", requirements 18.1, 18.3).
 * Screens read incidents, timelines and context and send acks only through this interface.
 * The live source holds the session; a source used by screens needs no Cognito session.
 */
import { createContext, createElement, useContext, type ReactNode } from "react";

export type Level = 0 | 1 | 2 | 3;
export type Tier = 1 | 2;
export type AckChannel = "web" | "phone";
export type IncidentStatus = "open" | "closed";

/** Timeline_Event as stored minus `pk` and `sk` (shape: `escalation-engine` design). */
interface EventBase {
  readonly incidentId: string;
  readonly seq: number;
  readonly at: string;
}
export type TimelineEvent =
  | (EventBase & { readonly type: "opened"; readonly sourceOccurredAt: string })
  | (EventBase & { readonly type: "light_set"; readonly lightLevel: Level })
  | (EventBase & { readonly type: "call_requested"; readonly tier: Tier; readonly name: string; readonly role: string })
  | (EventBase & {
      readonly type: "acked";
      readonly tier: Tier;
      readonly name: string;
      readonly role: string;
      readonly channel: AckChannel;
    })
  | (EventBase & { readonly type: "escalated"; readonly tier: Tier })
  | (EventBase & { readonly type: "unacknowledged"; readonly tier: Tier })
  | (EventBase & { readonly type: "closed"; readonly sourceOccurredAt: string });

/** One list item: the whitelist of design "Read API". */
export interface IncidentSummary {
  readonly incidentId: string;
  readonly status: IncidentStatus;
  readonly level?: Level;
  readonly lightLevel?: Level;
  readonly summary: string;
  readonly occurredAt: string;
  readonly source?: { readonly kind: string; readonly ref: string };
  /** Source-specific detail of the opening event, shown as received (14.7). Optional on the wire. */
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface IncidentList {
  readonly incidents: readonly IncidentSummary[];
  /** Server clock in epoch ms, for the countdown offset (13.4). */
  readonly serverTime: number;
  /** Present only when the page cap was hit before `limit` or the end (13.8). */
  readonly incomplete?: true;
}

export interface IncidentDetail {
  readonly incident: IncidentSummary;
  readonly timeline: readonly TimelineEvent[];
  readonly serverTime: number;
}

export type LogsStatus = "ok" | "partial" | "error";
export type CloudTrailStatus = "ok" | "throttled" | "error";

export interface ContextReply {
  readonly incidentId: string;
  readonly fetchedAt: string;
  /** Absent in the other-account reply (6.6), which has no window. */
  readonly window?: { readonly from: string; readonly to: string };
  /** Set instead of sections when the source is in another account (6.6). */
  readonly skipped?: "other_account";
  /** Absent when the incident has no logs section (14.4). */
  readonly logs?: {
    readonly status: LogsStatus;
    readonly lines: readonly { readonly at: string; readonly message: string; readonly group: string }[];
  };
  readonly cloudtrail?: {
    readonly status: CloudTrailStatus;
    readonly events: readonly {
      readonly at: string;
      readonly eventName: string;
      readonly eventSource: string;
      readonly resources: readonly string[];
      readonly actor: string;
    }[];
  };
}

export interface ReviewItem {
  readonly incidentId: string;
  readonly summary: string;
  readonly occurredAt: string;
  readonly level?: Level;
  readonly mttaSeconds?: number;
  readonly mttrSeconds?: number;
  readonly escalations: number;
  readonly channel?: AckChannel;
  readonly tier?: Tier;
}

export interface Review {
  readonly items: readonly ReviewItem[];
  readonly averageMttaSeconds?: number;
  readonly averageMttrSeconds?: number;
  readonly incomplete?: true;
}

/** A failed read keeps the data already shown; the screen offers retry (10.7). */
export type DataError =
  | { readonly kind: "network" }
  | { readonly kind: "unauthorized" }
  | { readonly kind: "not_found" }
  | { readonly kind: "bad_request" }
  | { readonly kind: "server" };

export type DataResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DataError };

/** Typed ack replies (11.5, 11.10). The button follows the timeline, not this result (11.11). */
export type AckOutcome =
  | { readonly result: "acked"; readonly tier: Tier; readonly channel: AckChannel }
  | { readonly result: "already_acked"; readonly tier: Tier; readonly channel: AckChannel }
  | { readonly result: "not_waiting" }
  | { readonly result: "error"; readonly error: DataError };

export type ConnectionStatus = "connecting" | "connected" | "disconnected";

export type Unsubscribe = () => void;

export interface DataSource {
  listIncidents(query: { status: IncidentStatus; limit?: number }): Promise<DataResult<IncidentList>>;
  getIncident(incidentId: string): Promise<DataResult<IncidentDetail>>;
  /** `refresh` asks for a rebuild; the server bounds it to one per 30 s (8.4). */
  getContext(incidentId: string, options?: { refresh?: boolean }): Promise<DataResult<ContextReply>>;
  getReview(query?: { limit?: number }): Promise<DataResult<Review>>;
  /** `channel` is sent only when set; the Ack button leaves it out (virtual-phone 8.10). */
  ack(request: { incidentId: string; tier?: Tier; channel?: AckChannel }): Promise<AckOutcome>;
  /** Every Timeline_Event pushed after the source parsed it (10.12, 10.13). */
  subscribeEvents(listener: (event: TimelineEvent) => void): Unsubscribe;
  /** Current socket state; compatible with `useSyncExternalStore`. */
  getConnectionStatus(): ConnectionStatus;
  /** Called on every status change. A change to `connected` means the caller refetches (10.3). */
  subscribeConnection(listener: (status: ConnectionStatus) => void): Unsubscribe;
}

const DataSourceContext = createContext<DataSource | undefined>(undefined);

export function DataSourceProvider(props: { readonly source: DataSource; readonly children?: ReactNode }) {
  return createElement(DataSourceContext.Provider, { value: props.source }, props.children);
}

export function useDataSource(): DataSource {
  const source = useContext(DataSourceContext);
  if (source === undefined) throw new Error("useDataSource needs a DataSourceProvider");
  return source;
}
