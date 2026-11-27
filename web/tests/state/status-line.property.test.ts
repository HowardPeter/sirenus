import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { ConnectionStatus } from '../../src/data/data-source';
import type { PushedTimelineEvent } from '../../src/data/live/parse-message';
import {
  rankIncidents,
  statusLineState,
  statusLineText,
  type RankedIncident,
} from '../../src/state/status-line';
import { labels, statusLine } from '../../src/text/ui-text';

const BASE_MS = Date.parse('2026-11-20T00:00:00.000Z');

const level = fc.option(fc.constantFrom(0, 1, 2, 3) as fc.Arbitrary<0 | 1 | 2 | 3>, { nil: undefined });
const occurredAt = fc
  .integer({ min: 0, max: 100_000 })
  .map((s) => new Date(BASE_MS + s * 1000).toISOString());
const socket = fc.constantFrom<ConnectionStatus>('connecting', 'connected', 'disconnected');

const event: PushedTimelineEvent = {
  incidentId: 'x',
  seq: 1,
  type: 'opened',
  at: '2026-11-20T10:00:00.000Z',
} as PushedTimelineEvent;

const incident = (withEvent: boolean) =>
  fc.record({
    level,
    occurredAt,
  }).map(
    (r): Omit<RankedIncident, 'id'> => ({
      occurredAt: r.occurredAt,
      ...(r.level !== undefined ? { level: r.level } : {}),
      ...(withEvent ? { latestEvent: event } : {}),
    }),
  );

const incidents = (withEvent: boolean) =>
  fc
    .array(incident(withEvent), { maxLength: 6 })
    .map((list) => list.map((i, n): RankedIncident => ({ ...i, id: `inc-${n}` })));

describe('Property 2: status line state', () => {
  /** **Validates: Requirements 2.2, 2.5, 2.6, 2.7, 2.8** */
  it('follows (Data_Held, last read failed, Socket, open incidents)', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), socket, incidents(true), (dataHeld, failed, sock, open) => {
        const s = statusLineState({ dataHeld, lastReadFailed: failed, socket: sock, openIncidents: open });
        if (!dataHeld) {
          expect(s.kind).toBe(failed ? 'unknown-level' : 'loading');
        } else if (sock !== 'connected') {
          expect(s.kind).toBe('offline');
        } else if (open.length === 0) {
          expect(s.kind).toBe(failed ? 'unknown-level' : 'quiet');
        } else {
          expect(s.kind).toBe('event');
        }
        // Quiet text only when the light would be green and the last read succeeded.
        if (s.kind === 'quiet') {
          expect(dataHeld && !failed && sock === 'connected' && open.length === 0).toBe(true);
        }
      }),
    );
  });

  /** **Validates: Requirements 2.3, 2.7** */
  it('shows the latest event of the first-ranked incident, read failed or not', () => {
    fc.assert(
      fc.property(fc.boolean(), incidents(true).filter((l) => l.length > 0), (failed, open) => {
        const s = statusLineState({
          dataHeld: true,
          lastReadFailed: failed,
          socket: 'connected',
          openIncidents: open,
        });
        expect(s).toEqual({ kind: 'event', incidentId: rankIncidents(open)[0]!.id, event });
        expect(statusLineText(s)).toBe(statusLine(event));
      }),
    );
  });

  it('first-load failure shows the unknown-level text', () => {
    const s = statusLineState({ dataHeld: false, lastReadFailed: true, socket: 'connected', openIncidents: [] });
    expect(statusLineText(s)).toBe(labels.levelUnknown);
  });

  it('refresh failure with nothing open shows unknown-level, never quiet', () => {
    const s = statusLineState({ dataHeld: true, lastReadFailed: true, socket: 'connected', openIncidents: [] });
    expect(statusLineText(s)).toBe(labels.levelUnknown);
    expect(statusLineText(s)).not.toBe(labels.allQuiet);
  });

  it('refresh failure with an open incident shows the event', () => {
    const open: RankedIncident[] = [{ id: 'a', level: 2, occurredAt: '2026-11-20T10:00:00.000Z', latestEvent: event }];
    const s = statusLineState({ dataHeld: true, lastReadFailed: true, socket: 'connected', openIncidents: open });
    expect(s.kind).toBe('event');
  });

  it('loading and quiet texts', () => {
    const base = { lastReadFailed: false, socket: 'connected', openIncidents: [] } as const;
    expect(statusLineText(statusLineState({ ...base, dataHeld: false }))).toBe(labels.loading);
    expect(statusLineText(statusLineState({ ...base, dataHeld: true }))).toBe(labels.allQuiet);
  });
});

describe('Property 5 (ranking): rankIncidents', () => {
  /** **Validates: Requirements 8.2** */
  it('orders by Level descending, no Level last, newest occurredAt first on ties', () => {
    fc.assert(
      fc.property(incidents(false), (list) => {
        const ranked = rankIncidents(list);
        expect(ranked).toHaveLength(list.length);
        for (let i = 1; i < ranked.length; i += 1) {
          const a = ranked[i - 1]!;
          const b = ranked[i]!;
          const la = a.level ?? -1;
          const lb = b.level ?? -1;
          expect(la).toBeGreaterThanOrEqual(lb);
          if (la === lb) {
            expect(Date.parse(a.occurredAt)).toBeGreaterThanOrEqual(Date.parse(b.occurredAt));
          }
        }
      }),
    );
  });

  it('is independent of input order', () => {
    fc.assert(
      fc.property(incidents(false), (list) => {
        expect(rankIncidents([...list].reverse()).map((i) => i.id)).toEqual(
          rankIncidents(list).map((i) => i.id),
        );
      }),
    );
  });
});
