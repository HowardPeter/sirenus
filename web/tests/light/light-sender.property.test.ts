import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { DisplayState } from '../../src/light/display-state';
import { createLightSender, type HeartbeatWorker } from '../../src/light/light-sender';
import { HEARTBEAT_TICK } from '../../src/light/heartbeat-protocol';
import { createFakeLightChannel } from '../support/fake-light-ports';

type Op =
  | { kind: 'state'; state: DisplayState }
  | { kind: 'timeline' }
  | { kind: 'socket' }
  | { kind: 'hello' }
  | { kind: 'tick' };

const displayState = fc.constantFrom<DisplayState>(0, 1, 2, 3, 'no-data', 'offline');
const op: fc.Arbitrary<Op> = fc.oneof(
  displayState.map((state): Op => ({ kind: 'state', state })),
  fc.constant<Op>({ kind: 'timeline' }),
  fc.constant<Op>({ kind: 'socket' }),
  fc.constant<Op>({ kind: 'hello' }),
  fc.constant<Op>({ kind: 'tick' }),
);

function setup() {
  const channel = createFakeLightChannel();
  let listener: ((event: { data: unknown }) => void) | undefined;
  const worker: HeartbeatWorker = {
    postMessage: () => {},
    addEventListener: (_type, l) => {
      listener = l;
    },
    terminate: () => {},
  };
  let clock = 1000;
  const sender = createLightSender({ channel, createWorker: () => worker, now: () => ++clock });
  sender.start();
  return { channel, sender, tick: () => listener?.({ data: HEARTBEAT_TICK }) };
}

describe('Property 18: light sender messages', () => {
  /**
   * **Validates: Requirements 20.1, 20.2, 20.3, 20.7, 20.8, 20.9**
   */
  it('sends one State_Message per change, Hello, Timeline_Event, Socket change and tick, with the current state and sentAt only', () => {
    fc.assert(
      fc.property(fc.array(op, { maxLength: 40 }), (ops) => {
        const { channel, sender, tick } = setup();
        let current: DisplayState = 'no-data';
        let expected = 0;
        for (const o of ops) {
          switch (o.kind) {
            case 'state':
              if (o.state !== current) expected += 1;
              current = o.state;
              sender.setState(o.state);
              break;
            case 'timeline':
              expected += 1;
              sender.notifyTimelineEvent();
              break;
            case 'socket':
              expected += 1;
              sender.notifySocketChange();
              break;
            case 'hello':
              expected += 1;
              channel.emitHello();
              break;
            case 'tick':
              expected += 1;
              tick();
              break;
          }
          expect(channel.sent).toHaveLength(expected);
          const last = channel.sent[expected - 1];
          if (last !== undefined) {
            expect(last.state).toBe(current);
            expect(Object.keys(last).sort()).toEqual(['sentAt', 'state']);
          }
        }
        const times = channel.sent.map((m) => m.sentAt);
        expect(times).toEqual([...times].sort((a, b) => a - b));
      }),
    );
  });

  /**
   * **Validates: Requirements 20.3**
   */
  it('sends nothing on Hello after stop', () => {
    const { channel, sender } = setup();
    sender.stop();
    channel.emitHello();
    expect(channel.sent).toHaveLength(0);
  });
});
