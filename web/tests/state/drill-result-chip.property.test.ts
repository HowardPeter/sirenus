import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { DrillPhase, DrillRun } from '../../src/data/drill-source';
import { RESULT_CHIP_MAX_AGE_MS, showResultChip } from '../../src/state/drill-cadence';

const RUNS = { numRuns: 100 };
const BASE_MS = Date.UTC(2026, 10, 20);
const phases = fc.constantFrom<DrillPhase>('warming', 'injecting', 'recovering', 'done');

const doneOffsetMs = fc.integer({ min: 0, max: 2 * 60 * 60 * 1000 });
/** Browser-clock age of the `done` time, from 1 minute behind the backend to 20 minutes old, with the boundary. */
const ageMs = fc.oneof(
  fc.integer({ min: -60_000, max: 20 * 60 * 1000 }),
  fc.constantFrom(-1, 0, RESULT_CHIP_MAX_AGE_MS - 1, RESULT_CHIP_MAX_AGE_MS, RESULT_CHIP_MAX_AGE_MS + 1),
);
const doneAtField = fc.constantFrom<'valid' | 'missing' | 'garbage'>(
  'valid',
  'valid',
  'valid',
  'valid',
  'missing',
  'garbage',
);

function makeRun(runId: string, phase: DrillPhase, doneAt: string | undefined): DrillRun {
  return {
    runId,
    scenarioId: 's1',
    phase,
    phaseStartedAt: doneAt === undefined ? {} : { done: doneAt },
    latestFaultEnd: new Date(BASE_MS).toISOString(),
    pageAlarmArn: 'arn', settling: false,
  } as DrillRun;
}

describe('Feature: control-room-drill, Property 12: Result_Chip shows exactly for a done Run under 10 minutes old and not dismissed', () => {
  // Feature: control-room-drill, Property 12
  /** **Validates: Requirements 15.1, 15.2, 3.2** */
  it('matches the rule for any phase, age, dismissal and done time', () => {
    fc.assert(
      fc.property(
        phases,
        doneOffsetMs,
        ageMs,
        doneAtField,
        fc.boolean(),
        fc.boolean(),
        fc.uuid(),
        fc.array(fc.uuid(), { maxLength: 4 }),
        (phase, offset, age, doneKind, dismissThis, hasRun, runId, otherIds) => {
          const doneMs = BASE_MS + offset;
          const nowMs = doneMs + age;
          const doneAt =
            doneKind === 'valid' ? new Date(doneMs).toISOString() : doneKind === 'garbage' ? 'not-a-time' : undefined;
          const run = hasRun ? makeRun(runId, phase, doneAt) : undefined;
          const dismissed = new Set(otherIds.filter((id) => id !== runId));
          if (dismissThis) dismissed.add(runId);

          const expected =
            hasRun && phase === 'done' && !dismissThis && doneKind === 'valid' && age < RESULT_CHIP_MAX_AGE_MS;
          expect(showResultChip({ run, nowMs, dismissedRunIds: dismissed })).toBe(expected);
        },
      ),
      RUNS,
    );
  });

  it('shows at 9:59.999 and hides at exactly 10:00 for an undismissed done Run', () => {
    const run = makeRun('r1', 'done', new Date(BASE_MS).toISOString());
    const none = new Set<string>();
    expect(showResultChip({ run, nowMs: BASE_MS + RESULT_CHIP_MAX_AGE_MS - 1, dismissedRunIds: none })).toBe(true);
    expect(showResultChip({ run, nowMs: BASE_MS + RESULT_CHIP_MAX_AGE_MS, dismissedRunIds: none })).toBe(false);
    expect(showResultChip({ run, nowMs: BASE_MS - 5_000, dismissedRunIds: none })).toBe(true);
  });
});
