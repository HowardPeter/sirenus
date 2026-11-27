/**
 * Status_Line state and incident ranking (design "Top_Bar and Status_Line"; requirements
 * 2.2 to 2.8, 8.2). Pure, no I/O. One ranking function serves the Status_Line and the
 * Incident tab, so the two cannot disagree.
 */
import type { ConnectionStatus, IncidentSummary as SourceSummary } from '../data/data-source';
import type { PushedTimelineEvent } from '../data/live/parse-message';
import type { Level } from '../light/display-state';
import { labels, statusLine } from '../text/ui-text';
import { levelOf, timelineOf, type IncidentStoreState } from './incident-store';

/** One open incident as the ranking and the status line see it. */
export interface RankedIncident {
  readonly id: string;
  readonly level?: Level;
  readonly occurredAt: string;
  /** Latest held Timeline_Event, highest `seq`; none when no event is held yet. */
  readonly latestEvent?: PushedTimelineEvent;
}

function instant(value: string): number {
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/**
 * Level descending; an incident without a Level below every incident with one; ties by
 * newest `occurredAt`, then by id so the order is total (8.2). Returns a new array.
 */
export function rankIncidents<T extends { id: string; level?: Level; occurredAt: string }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const la = a.level ?? -1;
    const lb = b.level ?? -1;
    if (la !== lb) return lb - la;
    const ta = instant(a.occurredAt);
    const tb = instant(b.occurredAt);
    if (ta !== tb) return tb > ta ? 1 : -1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** Open incidents of the live state, ranked (8.1, 8.2). */
export function rankedOpenIncidents(
  store: IncidentStoreState,
  summaries: Readonly<Record<string, SourceSummary>>,
): RankedIncident[] {
  return rankIncidents(
    store.openIds.map((id): RankedIncident => {
      const level = levelOf(store, id);
      const events = timelineOf(store, id);
      const latestEvent = events[events.length - 1];
      return {
        id,
        occurredAt: summaries[id]?.occurredAt ?? '',
        ...(level !== undefined ? { level } : {}),
        ...(latestEvent !== undefined ? { latestEvent } : {}),
      };
    }),
  );
}

/** One incident (open or closed) as the Status_Line sees it, from the held timeline (2.4). */
export function focusedIncident(
  store: IncidentStoreState,
  summaries: Readonly<Record<string, SourceSummary>>,
  id: string,
): RankedIncident {
  const events = timelineOf(store, id);
  const level = levelOf(store, id);
  const latestEvent = events[events.length - 1];
  return {
    id,
    occurredAt: summaries[id]?.occurredAt ?? '',
    ...(level !== undefined ? { level } : {}),
    ...(latestEvent !== undefined ? { latestEvent } : {}),
  };
}

export interface StatusLineInput {
  /** The open list has loaded successfully at least once. */
  readonly dataHeld: boolean;
  /** The latest open-list read failed. */
  readonly lastReadFailed: boolean;
  readonly socket: ConnectionStatus;
  readonly openIncidents: readonly RankedIncident[];
  /** The incident the Incident screen shows, if any; its own latest event wins over ranking (2.4). */
  readonly focus?: RankedIncident;
}

export type StatusLineState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'unknown-level' }
  | { readonly kind: 'offline' }
  | { readonly kind: 'quiet' }
  | { readonly kind: 'event'; readonly incidentId: string; readonly event: PushedTimelineEvent };

/**
 * Check order: no data and read failed (2.6), no data (2.5), Socket not connected (2.8),
 * read failed with nothing open (2.7), nothing open (2.2), else the latest event of the
 * first-ranked incident (2.3). An open incident with no event held yet shows "loading",
 * never quiet.
 */
export function statusLineState(input: StatusLineInput): StatusLineState {
  if (!input.dataHeld) return { kind: input.lastReadFailed ? 'unknown-level' : 'loading' };
  if (input.socket !== 'connected') return { kind: 'offline' };
  if (input.focus?.latestEvent !== undefined) {
    return { kind: 'event', incidentId: input.focus.id, event: input.focus.latestEvent };
  }
  if (input.openIncidents.length === 0) {
    return { kind: input.lastReadFailed ? 'unknown-level' : 'quiet' };
  }
  const first = rankIncidents(input.openIncidents)[0];
  if (first?.latestEvent === undefined) return { kind: 'loading' };
  return { kind: 'event', incidentId: first.id, event: first.latestEvent };
}

/** The Status_Line text of a state; all strings come from `ui-text.ts` (11.2). */
export function statusLineText(state: StatusLineState): string {
  switch (state.kind) {
    case 'loading':
      return labels.loading;
    case 'unknown-level':
      return labels.levelUnknown;
    case 'offline':
      return labels.offlineNotice;
    case 'quiet':
      return labels.allQuiet;
    case 'event':
      return statusLine(state.event);
  }
}
