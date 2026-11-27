import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { showAckButton } from '../../src/state/ack-rule';

const eventTypes = [
  'opened',
  'light_set',
  'called',
  'escalated',
  'unacknowledged',
  'acked',
  'closed',
  'note',
] as const;

const timelines = fc.array(fc.record({ type: fc.constantFrom(...eventTypes) }), { maxLength: 20 });
const statuses = fc.constantFrom('open' as const, 'closed' as const);

describe('Property 17: Ack button rule', () => {
  /**
   * **Validates: Requirements 11.1, 11.4, 11.11**
   */
  it('shows exactly when the incident is open and has no acked event', () => {
    fc.assert(
      fc.property(statuses, timelines, (status, events) => {
        const expected = status === 'open' && !events.some((e) => e.type === 'acked');
        expect(showAckButton(status, events)).toBe(expected);
      }),
    );
  });

  /**
   * **Validates: Requirements 11.11**
   */
  it('an unacknowledged event alone does not hide the button of an open incident', () => {
    fc.assert(
      fc.property(timelines, (events) => {
        const noAck = events.filter((e) => e.type !== 'acked');
        expect(showAckButton('open', [...noAck, { type: 'unacknowledged' }])).toBe(true);
      }),
    );
  });
});
