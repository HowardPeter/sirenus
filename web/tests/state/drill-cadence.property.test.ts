import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { DrillPhase, DrillRun, DrillScenario } from '../../src/data/drill-source';
import {
  ACTIVE_POLL_MS,
  DRILL_PHASES,
  IDLE_POLL_MS,
  controlLabel,
  endFaultView,
  phaseRows,
  pollIntervalMs,
} from '../../src/state/drill-cadence';
import { drillText } from '../../src/text/ui-text';

const RUNS = { numRuns: 100 };
const phases = fc.constantFrom<DrillPhase>('warming', 'injecting', 'recovering', 'done');
const activePhases = fc.constantFrom<DrillPhase>('warming', 'injecting', 'recovering');
const isoTime = fc
  .integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2027, 0, 1) })
  .map((ms) => new Date(ms).toISOString());

const phaseStartedAt = fc.record(
  {
    warming: isoTime,
    injecting: isoTime,
    recovering: isoTime,
    done: isoTime,
  },
  { requiredKeys: [] },
);

const runWith = (phase: fc.Arbitrary<DrillPhase>): fc.Arbitrary<DrillRun> =>
  fc.record(
    {
      runId: fc.uuid(),
      scenarioId: fc.constantFrom('s1', 's2', 's3', 's4'),
      phase,
      phaseStartedAt,
      endRequested: fc.oneof(isoTime, fc.constant('')),
      latestFaultEnd: isoTime,
      pageAlarmArn: fc.constant('arn'),
      settling: fc.constant(false),
    },
    { requiredKeys: ['runId', 'scenarioId', 'phase', 'phaseStartedAt', 'latestFaultEnd', 'pageAlarmArn', 'settling'] },
  );

const anyRun = runWith(phases);
const activeRun = runWith(activePhases);

const scenarios = fc
  .uniqueArray(fc.constantFrom('s1', 's2', 's3', 's4'))
  .map((ids): DrillScenario[] =>
    ids.map((id, order) => ({
      id,
      order,
      title: `Scn#${id}#`,
      postmortem: { company: 'c', date: 'd', url: 'https://example.com' },
      breaks: 'b',
      story: 's',
      maxDurationSeconds: 600,
    })),
  );

describe('Feature: control-room-drill, Property 3: Poll interval is 5 s, 30 s or none', () => {
  /** **Validates: Requirements 2.2, 2.3, 2.4** */
  it('is 5 s with an active run, 30 s without, none while hidden', () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), (hasActiveRun, tabHidden) => {
        const expected = tabHidden ? null : hasActiveRun ? 5_000 : 30_000;
        expect(pollIntervalMs({ hasActiveRun, tabHidden })).toBe(expected);
        expect(ACTIVE_POLL_MS).toBe(5_000);
        expect(IDLE_POLL_MS).toBe(30_000);
      }),
      RUNS,
    );
  });
});

describe('Feature: control-room-drill, Property 4: Control label has the title only when the scenario is found', () => {
  /** **Validates: Requirements 3.3, 3.4, 3.5, 3.6** */
  it('shows the phase for every active run and the title only when found', () => {
    fc.assert(
      fc.property(
        activeRun,
        fc.option(scenarios, { nil: undefined }),
        fc.integer({ min: 0, max: Date.UTC(2028, 0, 1) }),
        fc.boolean(),
        (run, list, nowMs, narrow) => {
          const label = controlLabel({ run, scenarios: list, nowMs, narrow });
          const phaseName = drillText.phaseNames[run.phase as 'warming' | 'injecting' | 'recovering'];
          const found = list?.find((s) => s.id === run.scenarioId);
          expect(label).toContain(phaseName);
          expect(label).not.toBe(drillText.startButton);
          if (!narrow && found) expect(label).toContain(found.title);
          else expect(label).not.toContain('Scn#');
          expect(label).not.toMatch(/[{}]/);
        },
      ),
      RUNS,
    );
  });

  it('shows Start drill without a run or with a done run', () => {
    fc.assert(
      fc.property(
        fc.option(runWith(fc.constant<DrillPhase>('done')), { nil: undefined }),
        fc.option(scenarios, { nil: undefined }),
        fc.boolean(),
        (run, list, narrow) => {
          expect(controlLabel({ run, scenarios: list, nowMs: 0, narrow })).toBe(drillText.startButton);
        },
      ),
      RUNS,
    );
  });
});

describe('Feature: control-room-drill, Property 5: Phase rows order, current mark, "Skipped" and "–"', () => {
  /** **Validates: Requirements 6.2, 13.1** */
  it('lists the three phases in order with the right marks', () => {
    fc.assert(
      fc.property(anyRun, (run) => {
        const rows = phaseRows(run);
        expect(rows.map((r) => r.phase)).toEqual([...DRILL_PHASES]);
        const current = run.phase === 'done' ? 3 : DRILL_PHASES.indexOf(run.phase);
        expect(rows.filter((r) => r.state === 'current')).toHaveLength(run.phase === 'done' ? 0 : 1);
        rows.forEach((row, i) => {
          const started = run.phaseStartedAt[row.phase];
          if (i > current) {
            expect(row.state).toBe('later');
            expect(row.text).toBe('–');
          } else if (i === current) {
            expect(row.state).toBe('current');
          } else if (started === undefined) {
            expect(row.state).toBe('skipped');
            expect(row.text).toBe('Skipped');
          } else {
            expect(row.state).toBe('past');
            expect(row.startedAt).toBe(started);
          }
        });
      }),
      RUNS,
    );
  });
});

describe('Feature: control-room-drill, Property 6: End fault button and "Ending the fault…" line follow phase and endRequested', () => {
  /** **Validates: Requirements 7.1, 7.3, 7.8** */
  it('shows the button, the ending line or nothing by phase and endRequested', () => {
    fc.assert(
      fc.property(anyRun, (run) => {
        const view = endFaultView(run);
        const early = run.phase === 'warming' || run.phase === 'injecting';
        const requested = run.endRequested !== undefined && run.endRequested !== '';
        if (!early) expect(view).toBe('none');
        else expect(view).toBe(requested ? 'ending' : 'button');
      }),
      RUNS,
    );
  });
});
