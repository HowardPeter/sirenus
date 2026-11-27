/**
 * Timeline store: pure, immutable, no I/O (design "Realtime", 10.1, 10.2, 10.6, 10.8 to 10.11).
 * Functions return a new state plus the refetches the caller must start.
 */
import type { PushedTimelineEvent } from '../data/live/parse-message';
import { incidentLevel, type Level } from '../light/display-state';

export type IncidentStatus = 'open' | 'closed';

export interface IncidentRecord {
  readonly id: string;
  readonly status: IncidentStatus;
  /** Held events, ordered by `seq`, no duplicates. */
  readonly events: readonly PushedTimelineEvent[];
  /** `lightLevel` of the list or incident reply (17.5). */
  readonly listLevel?: Level;
}

export interface IncidentStoreState {
  readonly incidents: Readonly<Record<string, IncidentRecord>>;
  /** Open list order: Read_API order (newest first); a new arrival goes first. */
  readonly openIds: readonly string[];
  readonly closedIds: readonly string[];
  /** True once the open list has loaded successfully at least once (17.1). */
  readonly listLoaded: boolean;
}

export type StoreEffect =
  | { readonly kind: 'refetch-incident'; readonly incidentId: string }
  | { readonly kind: 'refetch-open-list' };

export interface StoreResult {
  readonly state: IncidentStoreState;
  readonly effects: readonly StoreEffect[];
}

/** One incident as returned by a list or incident read. */
export interface IncidentSummary {
  readonly id: string;
  readonly status: IncidentStatus;
  readonly lightLevel?: Level;
}

export const emptyStore: IncidentStoreState = {
  incidents: {},
  openIds: [],
  closedIds: [],
  listLoaded: false,
};

function isLevel(value: unknown): value is Level {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

function maxSeq(events: readonly PushedTimelineEvent[]): number {
  const last = events[events.length - 1];
  return last === undefined ? 0 : last.seq;
}

/** Merge by `seq`: duplicates collapse, the held copy stays, order is by `seq`. */
function mergeEvents(
  held: readonly PushedTimelineEvent[],
  incoming: readonly PushedTimelineEvent[],
): readonly PushedTimelineEvent[] {
  const bySeq = new Map<number, PushedTimelineEvent>();
  for (const e of held) bySeq.set(e.seq, e);
  for (const e of incoming) if (!bySeq.has(e.seq)) bySeq.set(e.seq, e);
  return [...bySeq.values()].sort((a, b) => a.seq - b.seq);
}

function hasClosed(events: readonly PushedTimelineEvent[]): boolean {
  return events.some((e) => e.type === 'closed');
}

/** Store the record and keep the incident in exactly one list, by its status. */
function place(
  state: IncidentStoreState,
  record: IncidentRecord,
  newArrival: boolean,
): IncidentStoreState {
  const incidents = { ...state.incidents, [record.id]: record };
  const target = record.status === 'open' ? state.openIds : state.closedIds;
  const other = (record.status === 'open' ? state.closedIds : state.openIds).filter(
    (id) => id !== record.id,
  );
  // Already listed and not moved: keep its position. Otherwise it goes first.
  const next =
    !newArrival && target.includes(record.id)
      ? target
      : [record.id, ...target.filter((id) => id !== record.id)];
  return record.status === 'open'
    ? { ...state, incidents, openIds: next, closedIds: other }
    : { ...state, incidents, openIds: other, closedIds: next };
}

function recordFrom(
  id: string,
  status: IncidentStatus,
  events: readonly PushedTimelineEvent[],
  listLevel: Level | undefined,
): IncidentRecord {
  return { id, status, events, ...(listLevel !== undefined ? { listLevel } : {}) };
}

/**
 * Apply one pushed Timeline_Event.
 * - A held `seq` is dropped: no state change, no effect (10.1).
 * - A `seq` above held maximum plus one refetches the incident and the open list (10.2).
 * - An unknown incident refetches the open list (10.6).
 * - `closed` moves the incident from the open list to the closed list (10.8, 10.9).
 */
export function applyEvent(state: IncidentStoreState, event: PushedTimelineEvent): StoreResult {
  const known = state.incidents[event.incidentId];
  if (known?.events.some((e) => e.seq === event.seq)) return { state, effects: [] };

  const heldMax = known === undefined ? 0 : maxSeq(known.events);
  const gap = event.seq > heldMax + 1;
  const effects: StoreEffect[] = [];
  if (gap) effects.push({ kind: 'refetch-incident', incidentId: event.incidentId });
  if (gap || known === undefined) effects.push({ kind: 'refetch-open-list' });

  const events = mergeEvents(known?.events ?? [], [event]);
  const status: IncidentStatus = hasClosed(events) ? 'closed' : (known?.status ?? 'open');
  const record = recordFrom(event.incidentId, status, events, known?.listLevel);
  const moved = known === undefined || known.status !== status;
  return { state: place(state, record, moved), effects };
}

/**
 * Merge a refetched incident (summary plus full timeline). Events merge by
 * `seq` and never replace, so an event that arrived during the refetch is
 * kept. A held `closed` event outranks an `open` reply.
 */
export function mergeIncident(
  state: IncidentStoreState,
  summary: IncidentSummary,
  events: readonly PushedTimelineEvent[],
): IncidentStoreState {
  const known = state.incidents[summary.id];
  const merged = mergeEvents(known?.events ?? [], events);
  const status: IncidentStatus = hasClosed(merged) ? 'closed' : summary.status;
  const record = recordFrom(summary.id, status, merged, summary.lightLevel ?? known?.listLevel);
  return place(state, record, known === undefined || known.status !== status);
}

/**
 * Merge a successful open-list reply and mark the list loaded (17.1). The
 * reply decides which incidents are open and their order; held events are kept.
 * A held `closed` event still wins over the reply.
 */
export function mergeOpenList(
  state: IncidentStoreState,
  items: readonly IncidentSummary[],
): IncidentStoreState {
  const incidents: Record<string, IncidentRecord> = { ...state.incidents };
  const openIds: string[] = [];
  const closedIds = new Set(state.closedIds);
  const replyIds = new Set(items.map((i) => i.id));

  for (const item of items) {
    const known = incidents[item.id];
    const events = known?.events ?? [];
    const closed = hasClosed(events);
    incidents[item.id] = recordFrom(
      item.id,
      closed ? 'closed' : 'open',
      events,
      item.lightLevel ?? known?.listLevel,
    );
    if (closed) closedIds.add(item.id);
    else {
      openIds.push(item.id);
      closedIds.delete(item.id);
    }
  }
  // Known open incidents missing from the reply are not open on the server.
  for (const id of state.openIds) {
    const known = incidents[id];
    if (replyIds.has(id) || known === undefined) continue;
    incidents[id] = { ...known, status: 'closed' };
    closedIds.add(id);
  }
  return { incidents, openIds, closedIds: [...closedIds], listLoaded: true };
}

/** Merge a successful closed-list reply. */
export function mergeClosedList(
  state: IncidentStoreState,
  items: readonly IncidentSummary[],
): IncidentStoreState {
  let next = state;
  for (const item of items) {
    const known = next.incidents[item.id];
    if (known?.status === 'open') continue; // an open copy held locally is newer than a list read
    next = place(
      next,
      recordFrom(item.id, 'closed', known?.events ?? [], item.lightLevel ?? known?.listLevel),
      false,
    );
  }
  return next;
}

/** `light_set` events of an incident as input to `incidentLevel`; level 0 is a Level (10.11). */
export function lightSetsOf(
  record: IncidentRecord,
): readonly { readonly seq: number; readonly level: Level }[] {
  const out: { seq: number; level: Level }[] = [];
  for (const e of record.events) {
    if (e.type === 'light_set' && isLevel(e.lightLevel)) {
      out.push({ seq: e.seq, level: e.lightLevel });
    }
  }
  return out;
}

/** Level of one incident (17.4, 17.5); undefined when it has none (13.7). */
export function levelOf(state: IncidentStoreState, id: string): Level | undefined {
  const record = state.incidents[id];
  if (record === undefined) return undefined;
  return incidentLevel({
    lightSets: lightSetsOf(record),
    ...(record.listLevel !== undefined ? { listLevel: record.listLevel } : {}),
  });
}

/** Levels of the open incidents: the input of `currentLevel` and `displayState` (10.10, 10.11). */
export function openLevels(state: IncidentStoreState): readonly (Level | undefined)[] {
  return state.openIds.map((id) => levelOf(state, id));
}

/** Timeline of one incident in `seq` order. */
export function timelineOf(
  state: IncidentStoreState,
  id: string,
): readonly PushedTimelineEvent[] {
  return state.incidents[id]?.events ?? [];
}
