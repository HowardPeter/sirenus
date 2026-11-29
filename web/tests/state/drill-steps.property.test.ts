/**
 * Feature: control-room-drill, Property 13
 * Step state matches the step table, and an incident older than the `warming` start never counts
 * (16.2, 16.3, 16.4).
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { DrillRun } from "../../src/data/drill-source";
import {
  drillStepState,
  findDrillIncident,
  type DrillIncidentInput,
} from "../../src/state/drill-cadence";

const RUNS = { numRuns: 100 };
const WARMING_MS = 1_800_000_000_000;
const iso = (ms: number): string => new Date(ms).toISOString();

const activeRun = fc.constantFrom("warming", "injecting", "recovering").map(
  (phase): DrillRun => ({
    runId: "run-1",
    scenarioId: "s1",
    phase: phase as "warming" | "injecting" | "recovering",
    phaseStartedAt: { warming: iso(WARMING_MS) },
    latestFaultEnd: iso(WARMING_MS + 3_600_000),
    pageAlarmArn: "arn:test", settling: false,
  }),
);

const event = fc.record({
  type: fc.constantFrom("opened", "called", "acked", "escalated"),
  at: fc.integer({ min: 0, max: 600_000 }).map((d) => iso(WARMING_MS + d)),
  seq: fc.integer({ min: 1, max: 50 }),
  channel: fc.constantFrom("web", "phone", "other", undefined),
});

// Unique ids; the offset (ms from the warming start) may be before or after it.
const incidents = fc
  .array(
    fc.record({
      status: fc.constantFrom("open", "closed"),
      offset: fc.integer({ min: -3_600_000, max: 3_600_000 }),
      events: fc.array(event, { maxLength: 6 }),
    }),
    { maxLength: 8 },
  )
  .map((list): DrillIncidentInput[] =>
    list.map((x, i) => ({
      id: `inc-${i}`,
      status: x.status,
      occurredAt: iso(WARMING_MS + x.offset),
      events: x.events.map((e) => ({
        type: e.type,
        at: e.at,
        seq: e.seq,
        ...(e.channel === undefined ? {} : { channel: e.channel }),
      })),
    })),
  );

describe("Feature: control-room-drill, Property 13", () => {
  it("picks the newest open incident not older than the warming start; step state follows its acks", () => {
    fc.assert(
      fc.property(activeRun, incidents, (run, list) => {
        const eligible = list.filter(
          (i) => i.status === "open" && Date.parse(i.occurredAt) >= WARMING_MS,
        );
        const found = findDrillIncident(run, list);
        if (eligible.length === 0) expect(found).toBeUndefined();
        else {
          expect(found).toBeDefined();
          const newest = Math.max(...eligible.map((i) => Date.parse(i.occurredAt)));
          expect(Date.parse(found!.occurredAt)).toBe(newest);
          expect(eligible).toContain(found);
        }

        const state = drillStepState(run, list);
        expect(state.step3Done).toBe(false);
        if (found === undefined) {
          expect(state).toEqual({ step1Done: false, step2Done: false, step3Done: false, currentStep: 1 });
          return;
        }
        expect(state.incidentId).toBe(found.id);
        expect(state.step1Done).toBe(true);
        const acked = found.events.filter((e) => e.type === "acked");
        expect(state.step2Done).toBe(acked.length > 0);
        expect(state.currentStep).toBe(acked.length > 0 ? 3 : 2);
        if (acked.length === 0) {
          expect(state.ackedAt).toBeUndefined();
        } else {
          const first = [...acked].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))[0]!;
          expect(state.ackedAt).toBe(first.at);
          const expected = first.channel === "web" || first.channel === "phone" ? first.channel : undefined;
          expect(state.ackChannel).toBe(expected);
        }
      }),
      RUNS,
    );
  });

  it("never counts an incident older than the warming start, whatever its events", () => {
    fc.assert(
      fc.property(activeRun, incidents, (run, list) => {
        const older = list.map((i) => ({
          ...i,
          occurredAt: iso(WARMING_MS - 1 - Math.abs(Date.parse(i.occurredAt) - WARMING_MS)),
        }));
        expect(findDrillIncident(run, older)).toBeUndefined();
        expect(drillStepState(run, older).currentStep).toBe(1);
      }),
      RUNS,
    );
  });

  it("has no Drill_Incident without an Active_Run or without a warming start", () => {
    fc.assert(
      fc.property(incidents, (list) => {
        const done: DrillRun = { runId: "r", scenarioId: "s", phase: "done", phaseStartedAt: { warming: iso(WARMING_MS) }, latestFaultEnd: iso(WARMING_MS), pageAlarmArn: "arn:test", settling: false };
        const noWarming: DrillRun = { runId: "r", scenarioId: "s", phase: "injecting", phaseStartedAt: {}, latestFaultEnd: iso(WARMING_MS), pageAlarmArn: "arn:test", settling: false };
        for (const run of [undefined, done, noWarming]) {
          expect(findDrillIncident(run, list)).toBeUndefined();
          expect(drillStepState(run, list).currentStep).toBe(1);
        }
      }),
      RUNS,
    );
  });
});
