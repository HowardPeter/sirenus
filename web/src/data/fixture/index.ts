import type {
  AckOutcome,
  ConnectionStatus,
  ContextReply,
  DataResult,
  DataSource,
  IncidentDetail,
  IncidentList,
  IncidentSummary,
  Review,
  TimelineEvent,
} from "../data-source";
import {
  closedIncident,
  closedTimeline,
  fixtureContext,
  fixtureReview,
  openIncident,
  openTimeline,
} from "./fixture-data";

export interface FixtureOptions {
  readonly incidents?: readonly IncidentSummary[];
  readonly timelines?: Readonly<Record<string, readonly TimelineEvent[]>>;
  readonly context?: Omit<ContextReply, "incidentId">;
  readonly review?: Review;
  readonly ackOutcome?: AckOutcome;
  readonly connection?: ConnectionStatus;
  /** Epoch ms, or a function read on every reply so a countdown keeps running. */
  readonly serverTime?: number | (() => number);
}

/** A fixture source plus handles for tests to push events and flip the connection. */
export interface FixtureDataSource extends DataSource {
  emit(event: TimelineEvent): void;
  setConnection(status: ConnectionStatus): void;
}

const ok = <T>(value: T): DataResult<T> => ({ ok: true, value });

/** Static source for component tests: no fetch, no Socket, no Cognito session (18.3). */
export function createFixtureDataSource(options: FixtureOptions = {}): FixtureDataSource {
  const incidents = options.incidents ?? [openIncident, closedIncident];
  const timelines = options.timelines ?? {
    [openIncident.incidentId]: openTimeline,
    [closedIncident.incidentId]: closedTimeline,
  };
  const serverTimeOption = options.serverTime ?? Date.parse("2026-01-01T10:00:30.000Z");
  const now = () => (typeof serverTimeOption === "function" ? serverTimeOption() : serverTimeOption);
  const eventListeners = new Set<(event: TimelineEvent) => void>();
  const connectionListeners = new Set<(status: ConnectionStatus) => void>();
  let connection: ConnectionStatus = options.connection ?? "connected";

  return {
    async listIncidents({ status, limit = 20 }) {
      const list: IncidentList = {
        incidents: incidents.filter((i) => i.status === status).slice(0, limit),
        serverTime: now(),
      };
      return ok(list);
    },
    async getIncident(incidentId) {
      const incident = incidents.find((i) => i.incidentId === incidentId);
      if (incident === undefined) return { ok: false, error: { kind: "not_found" } };
      const detail: IncidentDetail = { incident, timeline: timelines[incidentId] ?? [], serverTime: now() };
      return ok(detail);
    },
    async getContext(incidentId) {
      if (!incidents.some((i) => i.incidentId === incidentId)) return { ok: false, error: { kind: "not_found" } };
      return ok({ incidentId, ...(options.context ?? fixtureContext) });
    },
    async getReview(query) {
      const review = options.review ?? fixtureReview;
      return ok(query?.limit === undefined ? review : { ...review, items: review.items.slice(0, query.limit) });
    },
    async ack() {
      return options.ackOutcome ?? { result: "not_waiting" };
    },
    subscribeEvents(listener) {
      eventListeners.add(listener);
      return () => void eventListeners.delete(listener);
    },
    getConnectionStatus: () => connection,
    subscribeConnection(listener) {
      connectionListeners.add(listener);
      return () => void connectionListeners.delete(listener);
    },
    emit(event) {
      for (const listener of [...eventListeners]) listener(event);
    },
    setConnection(status) {
      if (status === connection) return;
      connection = status;
      for (const listener of [...connectionListeners]) listener(status);
    },
  };
}
