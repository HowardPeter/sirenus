/**
 * Feature: control-room-drill, Property 14
 * Notice, step-2 popover and failed-result popover fire at most once per run id and never on a first
 * read; an ack at the baseline never opens the popover, whichever of the first drill read and the first
 * incident-store load finishes first; a later ack opens it once; popovers never fire when the tab is
 * hidden or a dialog is open (14.1, 14.3, 15.6, 16.8, 16.9).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { DrillPhase, DrillRun } from "../../src/data/drill-source";
import {
  EMPTY_FIRING_RECORD,
  checkReadTransition,
  checkStepTransition,
  hasFired,
  type DrillStepState,
  type FiringRecord,
  type PopoverGate,
  type StepBaseline,
} from "../../src/state/drill-cadence";

const RUNS = { numRuns: 100 };

const gateArb: fc.Arbitrary<PopoverGate> = fc.record({ tabVisible: fc.boolean(), dialogOpen: fc.boolean() });
const gateOpen = (g: PopoverGate): boolean => g.tabVisible && !g.dialogOpen;
const OPEN: PopoverGate = { tabVisible: true, dialogOpen: false };

const runArb: fc.Arbitrary<DrillRun> = fc
  .record({
    runId: fc.constantFrom("run-a", "run-b"),
    phase: fc.constantFrom<DrillPhase>("warming", "injecting", "recovering", "done"),
    endReason: fc.constantFrom("ended", "max_duration", "safety_alarm", "failed", undefined),
  })
  .map(
    ({ runId, phase, endReason }): DrillRun => ({
      runId,
      scenarioId: "s1",
      phase,
      ...(phase === "done" && endReason !== undefined ? { endReason } : {}),
      phaseStartedAt: {},
      latestFaultEnd: "2030-01-01T00:00:00.000Z",
      pageAlarmArn: "arn", settling: false,
    }),
  );

const step = (step2Done: boolean): DrillStepState => ({
  step1Done: true,
  step2Done,
  step3Done: false,
  currentStep: step2Done ? 3 : 2,
});

const injecting: DrillRun = {
  runId: "run-a",
  scenarioId: "s1",
  phase: "injecting",
  phaseStartedAt: {},
  latestFaultEnd: "2030-01-01T00:00:00.000Z",
  pageAlarmArn: "arn", settling: false,
};

describe("Feature: control-room-drill, Property 14", () => {
  /** **Validates: Requirements 14.1, 14.3, 15.6** */
  it("notice and failed-result popover: never on the first read, at most once per run id, popover only with an open gate", () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ run: fc.option(runArb, { nil: undefined }), gate: gateArb }), {
          minLength: 1,
          maxLength: 25,
        }),
        (reads) => {
          let record: FiringRecord = EMPTY_FIRING_RECORD;
          let previous: { run: DrillRun | undefined } | undefined;
          const notices: Record<string, number> = {};
          const popovers: Record<string, number> = {};
          reads.forEach((read, index) => {
            const result = checkReadTransition({ previous, next: read.run, record, gate: read.gate });
            if (index === 0) {
              expect(result.showNotice).toBe(false);
              expect(result.openResultPopover).toBe(false);
            }
            if (result.openResultPopover) expect(gateOpen(read.gate)).toBe(true);
            if (read.run !== undefined) {
              if (result.showNotice) notices[read.run.runId] = (notices[read.run.runId] ?? 0) + 1;
              if (result.openResultPopover) popovers[read.run.runId] = (popovers[read.run.runId] ?? 0) + 1;
            }
            record = result.record;
            previous = { run: read.run };
          });
          for (const count of Object.values(notices)) expect(count).toBeLessThanOrEqual(1);
          for (const count of Object.values(popovers)) expect(count).toBeLessThanOrEqual(1);
        },
      ),
      RUNS,
    );
  });

  /** **Validates: Requirements 14.1, 15.6** */
  it("a Run reaching injecting fires the notice once; a failed finish opens the popover once when the gate is open", () => {
    fc.assert(
      fc.property(gateArb, (gate) => {
        const warming: DrillRun = { ...injecting, phase: "warming" };
        const failed: DrillRun = { ...injecting, phase: "done", endReason: "failed" };
        let record: FiringRecord = EMPTY_FIRING_RECORD;
        const first = checkReadTransition({ previous: undefined, next: warming, record, gate });
        expect(first.showNotice).toBe(false);
        const toInjecting = checkReadTransition({ previous: { run: warming }, next: injecting, record, gate });
        expect(toInjecting.showNotice).toBe(true);
        record = toInjecting.record;
        const again = checkReadTransition({ previous: { run: warming }, next: injecting, record, gate });
        expect(again.showNotice).toBe(false);
        const toFailed = checkReadTransition({ previous: { run: injecting }, next: failed, record, gate });
        expect(toFailed.openResultPopover).toBe(gateOpen(gate));
        record = toFailed.record;
        // Replaying the same transition: a fired popover stays fired; a gate-blocked one may fire once later.
        const replay = checkReadTransition({ previous: { run: injecting }, next: failed, record, gate: OPEN });
        expect(replay.openResultPopover).toBe(!gateOpen(gate));
      }),
      RUNS,
    );
  });

  /** **Validates: Requirements 16.8, 16.9** */
  it("an ack at the baseline never opens the popover, whether the store loads before or after the first drill read", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("storeFirst", "readFirst", "together"),
        fc.boolean(),
        fc.array(gateArb, { minLength: 1, maxLength: 6 }),
        (order, ackAtBaseline, gates) => {
          let record: FiringRecord = EMPTY_FIRING_RECORD;
          let baseline: StepBaseline | undefined;
          const gate = gates[0]!;
          if (order !== "together") {
            const partial = checkStepTransition({
              baseline,
              firstReadDone: order === "readFirst",
              firstStoreLoaded: order === "storeFirst",
              run: injecting,
              step: step(ackAtBaseline),
              record,
              gate,
            });
            expect(partial.openRunningPopover).toBe(false);
            expect(partial.baseline).toBeUndefined();
            baseline = partial.baseline;
            record = partial.record;
          }
          const both = checkStepTransition({
            baseline,
            firstReadDone: true,
            firstStoreLoaded: true,
            run: injecting,
            step: step(ackAtBaseline),
            record,
            gate,
          });
          expect(both.openRunningPopover).toBe(false);
          expect(both.baseline).toEqual({ step2Done: ackAtBaseline });
          baseline = both.baseline;
          record = both.record;
          if (ackAtBaseline) {
            for (const g of gates) {
              const r = checkStepTransition({
                baseline,
                firstReadDone: true,
                firstStoreLoaded: true,
                run: injecting,
                step: step(true),
                record,
                gate: g,
              });
              expect(r.openRunningPopover).toBe(false);
              baseline = r.baseline;
              record = r.record;
            }
            expect(hasFired(record, injecting.runId, "step2Popover")).toBe(false);
          }
        },
      ),
      RUNS,
    );
  });

  /** **Validates: Requirements 16.8, 16.9** */
  it("a later ack by Socket opens the popover once with an open gate, never when hidden or a dialog is open", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("storeFirst", "readFirst"),
        gateArb,
        fc.array(fc.record({ acked: fc.boolean(), gate: gateArb }), { maxLength: 10 }),
        (order, ackGate, later) => {
          let record: FiringRecord = EMPTY_FIRING_RECORD;
          const partial = checkStepTransition({
            baseline: undefined,
            firstReadDone: order === "readFirst",
            firstStoreLoaded: order === "storeFirst",
            run: injecting,
            step: step(false),
            record,
            gate: OPEN,
          });
          let baseline = checkStepTransition({
            baseline: partial.baseline,
            firstReadDone: true,
            firstStoreLoaded: true,
            run: injecting,
            step: step(false),
            record,
            gate: OPEN,
          }).baseline;
          expect(baseline).toEqual({ step2Done: false });
          const ack = checkStepTransition({
            baseline,
            firstReadDone: true,
            firstStoreLoaded: true,
            run: injecting,
            step: step(true),
            record,
            gate: ackGate,
          });
          expect(ack.openRunningPopover).toBe(gateOpen(ackGate));
          baseline = ack.baseline;
          record = ack.record;
          let fires = ack.openRunningPopover ? 1 : 0;
          for (const l of later) {
            const r = checkStepTransition({
              baseline,
              firstReadDone: true,
              firstStoreLoaded: true,
              run: injecting,
              step: step(l.acked),
              record,
              gate: l.gate,
            });
            if (r.openRunningPopover) {
              fires += 1;
              expect(gateOpen(l.gate)).toBe(true);
            }
            baseline = r.baseline;
            record = r.record;
          }
          expect(fires).toBeLessThanOrEqual(1);
        },
      ),
      RUNS,
    );
  });
});
