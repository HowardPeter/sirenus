import { act, renderHook } from '@testing-library/react';
import fc from 'fast-check';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it } from 'vitest';
import { DataSourceProvider, type DataSource } from '../../src/data/data-source';
import type { DrillPhase, DrillResult, DrillRun, DrillSource } from '../../src/data/drill-source';
import { DrillStateProvider, useDrillState } from '../../src/app/drill-state';

const RUNS = { numRuns: 100 };

type Reply = { readonly ok: true; readonly run: DrillRun | undefined } | { readonly ok: false };

const phases = fc.constantFrom<DrillPhase>('warming', 'injecting', 'recovering', 'done');
let counter = 0;
const makeRun = (phase: DrillPhase): DrillRun => ({
  runId: `run-${++counter}`,
  scenarioId: 'the-regex',
  phase,
  phaseStartedAt: {},
  latestFaultEnd: '2026-11-20T10:00:00.000Z',
  pageAlarmArn: 'arn:test', settling: false,
});

// A reply is a failure, an empty list (no Run), or a Run (the id is made unique when it is built).
const replyArb = (allowEmpty: boolean): fc.Arbitrary<Reply> =>
  fc.oneof(
    fc.constant<Reply>({ ok: false }),
    ...(allowEmpty ? [fc.constant<Reply>({ ok: true, run: undefined })] : []),
    phases.map<Reply>((p) => ({ ok: true, run: makeRun(p) })),
  );

interface Pending<T> {
  readonly resolve: (r: DrillResult<T>) => void;
}

function scriptedSource() {
  const reads: Pending<readonly DrillRun[]>[] = [];
  const mutations: Pending<DrillRun>[] = [];
  const source: DrillSource = {
    listScenarios: async () => ({ ok: true, value: [] }),
    listRuns: () => new Promise((resolve) => reads.push({ resolve })),
    start: () => new Promise((resolve) => mutations.push({ resolve })),
    end: () => new Promise((resolve) => mutations.push({ resolve })),
  };
  return { source, reads, mutations };
}

const settle = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });

const replyRuns = (p: Pending<readonly DrillRun[]>, r: Reply) =>
  p.resolve(r.ok ? { ok: true, value: r.run ? [r.run] : [] } : { ok: false, error: { kind: 'server' } });

const replyMutation = (p: Pending<DrillRun>, r: Reply) =>
  p.resolve(r.ok && r.run ? { ok: true, value: r.run } : { ok: false, error: { kind: 'server' } });

const dataSource = { subscribeEvents: () => () => {} } as unknown as DataSource;
const session = { getAccessToken: async () => 'token' } as never;
const loadConfig = async () => ({ status: 'on', drillApiUrl: 'https://drill.example.test', callMode: 'real' }) as never;

describe('drill state reply ordering', () => {
  // Feature: control-room-drill, Property 10
  // Validates: Requirements 2.6, 7.8, 10.5
  it('Property 10: the shown Run is the reply of the newest request made; a failed read leaves it unchanged', async () => {
    await fc.assert(
      fc.asyncProperty(
        replyArb(true), // first read at turn-on
        replyArb(true), // read in flight when the mutation is requested
        fc.boolean(), // mutation = start (true) or end (false)
        replyArb(false), // start or end reply (a Run, or a failure)
        fc.boolean(), // the mutation reply arrives before the in-flight read reply
        replyArb(true), // read made after an accepted start or end
        async (first, inFlight, isStart, mutation, mutationFirst, followUp) => {
          const { source, reads, mutations } = scriptedSource();
          const createSource = () => source;
          const wrapper = ({ children }: { children?: ReactNode }) =>
            createElement(
              DataSourceProvider,
              { source: dataSource },
              createElement(DrillStateProvider, { session, loadConfig, createSource, children }),
            );
          const { result, unmount } = renderHook(() => useDrillState(), { wrapper });
          try {
            await settle();
            expect(reads).toHaveLength(1);
            replyRuns(reads[0]!, first);
            await settle();
            let expected = first.ok ? first.run : undefined;
            expect(result.current.run?.runId).toBe(expected?.runId);

            // Request order: in-flight read, start or end, then (if accepted) the follow-up read.
            act(() => result.current.refresh());
            await settle();
            expect(reads).toHaveLength(2);
            await act(async () => {
              void (isStart ? result.current.start('the-regex') : result.current.end('run-x'));
            });
            await settle();
            expect(mutations).toHaveLength(1);

            const arriveRead = async () => {
              replyRuns(reads[1]!, inFlight);
              await settle();
            };
            const arriveMutation = async () => {
              replyMutation(mutations[0]!, mutation);
              await settle();
            };
            if (mutationFirst) {
              await arriveMutation();
              await arriveRead();
            } else {
              await arriveRead();
              await arriveMutation();
            }

            const accepted = mutation.ok && mutation.run !== undefined;
            if (accepted) {
              expect(reads).toHaveLength(3);
              replyRuns(reads[2]!, followUp);
              await settle();
            } else {
              expect(reads).toHaveLength(2);
            }

            // Newest request with a successful reply wins; failed replies change nothing.
            if (inFlight.ok) expected = inFlight.run;
            if (accepted) expected = mutation.run;
            if (accepted && followUp.ok) expected = followUp.run;
            expect(result.current.run?.runId).toBe(expected?.runId);
          } finally {
            unmount();
          }
        },
      ),
      RUNS,
    );
  });
});
