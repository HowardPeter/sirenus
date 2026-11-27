import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { PushedTimelineEvent } from '../../src/data/live/parse-message';
import { currentLevel, displayState, type Level } from '../../src/light/display-state';
import { applyEvent, emptyStore, openLevels, type IncidentStoreState } from '../../src/state/incident-store';

const IDS = ['inc-a', 'inc-b', 'inc-c'] as const;

type Op =
  | { readonly kind: 'light'; readonly id: string; readonly level: Level }
  | { readonly kind: 'note'; readonly id: string }
  | { readonly kind: 'closed'; readonly id: string };

const level = fc.constantFrom<Level>(0, 1, 2, 3);
const id = fc.constantFrom(...IDS);
const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('light' as const), id, level }),
  fc.record({ kind: fc.constant('note' as const), id }),
  fc.record({ kind: fc.constant('closed' as const), id }),
);

describe('Property 19: closing and level 0', () => {
  /**
   * **Validates: Requirements 10.8, 10.9, 10.10, 10.11**
   */
  it('moves a closed incident between lists and recomputes Level, data-level and Display_State with level 0 as a Level', () => {
    fc.assert(
      fc.property(fc.array(op, { minLength: 1, maxLength: 40 }), (ops) => {
        let state: IncidentStoreState = { ...emptyStore, listLoaded: true };
        const nextSeq = new Map<string, number>();
        const closed = new Set<string>();
        const lastLevel = new Map<string, Level>();
        const seen: string[] = [];

        for (const o of ops) {
          const seq = (nextSeq.get(o.id) ?? 0) + 1; // contiguous: no gap, no refetch
          nextSeq.set(o.id, seq);
          const base = { incidentId: o.id, seq, at: '2026-11-20T10:00:00.000Z' };
          const event: PushedTimelineEvent =
            o.kind === 'light'
              ? { ...base, type: 'light_set', lightLevel: o.level }
              : { ...base, type: o.kind === 'closed' ? 'closed' : 'note' };
          state = applyEvent(state, event).state;

          if (!seen.includes(o.id)) seen.push(o.id);
          if (o.kind === 'light') lastLevel.set(o.id, o.level);
          if (o.kind === 'closed') closed.add(o.id);

          // Lists: every seen incident is in exactly one list, by closed or not.
          for (const s of seen) {
            expect(state.openIds.includes(s)).toBe(!closed.has(s));
            expect(state.closedIds.includes(s)).toBe(closed.has(s));
          }

          // Recomputed from the remaining open incidents; level 0 is a Level.
          const openSeen = seen.filter((s) => !closed.has(s));
          const known = openSeen
            .map((s) => lastLevel.get(s))
            .filter((l): l is Level => l !== undefined);
          const expectedCurrent: Level = known.length === 0 ? 0 : (Math.max(...known) as Level);

          const levels = openLevels(state);
          expect(levels.length).toBe(openSeen.length);
          // The root `data-level` is the current Level.
          expect(currentLevel(levels)).toBe(expectedCurrent);

          const display = displayState({ listLoaded: true, socketUp: true, openLevels: levels });
          if (openSeen.length === 0) expect(display).toBe(0);
          else if (known.length === 0) expect(display).toBe('no-data');
          else expect(display).toBe(expectedCurrent);
        }
      }),
      { numRuns: 200 },
    );
  });
});
