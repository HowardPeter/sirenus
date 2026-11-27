import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { PushedTimelineEvent } from '../../src/data/live/parse-message';
import { applyEvent, emptyStore, timelineOf, type IncidentStoreState } from '../../src/state/incident-store';

const INCIDENT_ID = 'inc-1';

function eventAt(seq: number): PushedTimelineEvent {
  return { incidentId: INCIDENT_ID, seq, type: 'note', at: '2026-11-20T10:00:00.000Z' };
}

// Delivery order with duplicates, reordering and losses: any list of seqs in 1..12.
const deliveries = fc.array(fc.integer({ min: 1, max: 12 }), { minLength: 1, maxLength: 40 });

describe('Property 13: apply by seq', () => {
  /**
   * **Validates: Requirements 10.1, 10.2**
   */
  it('holds the delivered events by seq without duplicates and refetches exactly on a gap', () => {
    fc.assert(
      fc.property(deliveries, (seqs) => {
        let state: IncidentStoreState = emptyStore;
        const held = new Set<number>();

        for (const seq of seqs) {
          const heldMax = held.size === 0 ? 0 : Math.max(...held);
          const alreadyHeld = held.has(seq);
          const result = applyEvent(state, eventAt(seq));

          const refetches = result.effects.filter((e) => e.kind === 'refetch-incident');
          const expectRefetch = !alreadyHeld && seq > heldMax + 1;
          expect(refetches.length).toBe(expectRefetch ? 1 : 0);
          if (alreadyHeld) {
            expect(result.effects).toEqual([]);
            expect(result.state).toBe(state);
          }

          held.add(seq);
          state = result.state;
          const timeline = timelineOf(state, INCIDENT_ID).map((e) => e.seq);
          expect(timeline).toEqual([...held].sort((a, b) => a - b));
        }
      }),
      { numRuns: 200 },
    );
  });
});
