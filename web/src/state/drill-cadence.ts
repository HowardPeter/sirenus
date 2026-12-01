// Pure drill helpers: poll interval, control label, phase rows, End fault rule.
// See design "Drill state and refresh" and "Drill_Control, Start_Dialog, Running_Popover".
// No clock reads: callers pass the browser time, so tests need no fake timers.
import type { DrillPhase, DrillRun, DrillScenario } from "../data/drill-source";
import { formatDuration } from "../format";
import { drillText } from "../text/ui-text";

export const ACTIVE_POLL_MS = 5_000;
export const IDLE_POLL_MS = 30_000;

/** The drill order of Phases shown to the user. */
export const DRILL_PHASES = ["warming", "injecting", "recovering"] as const;
export type ActivePhase = (typeof DRILL_PHASES)[number];

export type ActiveRun = DrillRun & { readonly phase: ActivePhase };

/** An Active_Run is a Run in `warming`, `injecting` or `recovering`. */
export function isActiveRun(run: DrillRun | undefined): run is ActiveRun {
  return run !== undefined && run.phase !== "done";
}

/** Seconds after `done` that the engine waits for the page alarm at most; mirrors the drill engine's settle cap. */
export const SETTLE_WAIT_SECONDS = 300;

/** A finished Run still waiting for its alarm to return to OK: Start drill stays off. */
export function isSettlingRun(run: DrillRun | undefined): run is DrillRun {
  return run !== undefined && run.phase === "done" && run.settling;
}

/** Time (ISO) from which the next drill can start: `done` start plus the settle cap. Undefined without a `done` time. */
export function settleReadyAt(run: DrillRun): string | undefined {
  const done = run.phaseStartedAt.done;
  if (done === undefined) return undefined;
  const ms = Date.parse(done);
  return Number.isFinite(ms) ? new Date(ms + SETTLE_WAIT_SECONDS * 1000).toISOString() : undefined;
}

/** 5 s while a Run is active or settling, 30 s otherwise, none while the tab is hidden (2.2, 2.3, 2.4). */
export function pollIntervalMs(input: { readonly hasActiveRun: boolean; readonly tabHidden: boolean }): number | null {
  if (input.tabHidden) return null;
  return input.hasActiveRun ? ACTIVE_POLL_MS : IDLE_POLL_MS;
}

/** Seconds since the phase began on the browser clock, never below zero; undefined without a start time. */
export function secondsInPhase(run: DrillRun, nowMs: number): number | undefined {
  if (run.phase === "done") return undefined;
  const startedAt = run.phaseStartedAt[run.phase];
  if (startedAt === undefined) return undefined;
  const startMs = Date.parse(startedAt);
  if (!Number.isFinite(startMs)) return undefined;
  return Math.max(0, (nowMs - startMs) / 1000);
}

export interface ControlLabelInput {
  /** Latest Run, or undefined when none or the first read has not finished. */
  readonly run: DrillRun | undefined;
  /** Loaded Drill_Scenarios, or undefined when not loaded. */
  readonly scenarios: readonly DrillScenario[] | undefined;
  readonly nowMs: number;
  /** Viewport narrower than 768 px. */
  readonly narrow: boolean;
}

export function fill(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/g, (_m, key: string) => values[key] ?? "");
}

/** Label of the Drill_Control (3.2 to 3.6). Start drill unless an Active_Run exists. */
export function controlLabel(input: ControlLabelInput): string {
  const { run, scenarios, nowMs, narrow } = input;
  if (!isActiveRun(run)) return drillText.startButton;
  const phase = drillText.phaseNames[run.phase];
  if (narrow) return fill(drillText.controlRunningShort, { phase });
  const seconds = secondsInPhase(run, nowMs);
  const time = seconds === undefined ? "" : formatDuration(seconds);
  const title = scenarios?.find((s) => s.id === run.scenarioId)?.title;
  const template = title === undefined ? drillText.controlRunningNoTitle : drillText.controlRunning;
  return fill(template, { title: title ?? "", phase, time }).trim();
}

export type PhaseRowState = "past" | "current" | "skipped" | "later";

export interface PhaseRow {
  readonly phase: ActivePhase;
  readonly name: string;
  readonly state: PhaseRowState;
  /** Start time (ISO) when the Phase has begun. */
  readonly startedAt?: string;
  /** "Skipped" or "–" for those states, otherwise absent (the caller formats the time). */
  readonly text?: string;
}

/**
 * The three Phases in drill order (6.2, 13.1). The current one is marked; a past Phase without a
 * start time is "Skipped"; a later one is "–". A `done` Run has no current Phase.
 */
export function phaseRows(run: DrillRun): readonly PhaseRow[] {
  const currentIndex = run.phase === "done" ? DRILL_PHASES.length : DRILL_PHASES.indexOf(run.phase);
  return DRILL_PHASES.map((phase, index): PhaseRow => {
    const name = drillText.phaseNames[phase];
    const startedAt = run.phaseStartedAt[phase];
    if (index > currentIndex) return { phase, name, state: "later", text: drillText.phaseLater };
    if (index === currentIndex) {
      return startedAt === undefined ? { phase, name, state: "current" } : { phase, name, state: "current", startedAt };
    }
    return startedAt === undefined
      ? { phase, name, state: "skipped", text: drillText.phaseSkipped }
      : { phase, name, state: "past", startedAt };
  });
}

export type EndFaultView = "button" | "ending" | "none";

/**
 * End fault rule (7.1, 7.3, 7.8): button while `warming` or `injecting` with no `endRequested`;
 * the "Ending the fault…" line while one is set; nothing in `recovering` or `done`.
 */
export function endFaultView(run: Pick<DrillRun, "phase" | "endRequested">): EndFaultView {
  const phase: DrillPhase = run.phase;
  if (phase !== "warming" && phase !== "injecting") return "none";
  return run.endRequested === undefined || run.endRequested === "" ? "button" : "ending";
}

/** A finished Run shows as the Result_Chip for less than 10 minutes (15.1, 15.2). */
export const RESULT_CHIP_MAX_AGE_MS = 10 * 60 * 1000;

export interface ResultChipInput {
  /** Latest Run, or undefined when none or the first read has not finished. */
  readonly run: DrillRun | undefined;
  readonly nowMs: number;
  /** Run ids the user closed with ✕ during this tab session. */
  readonly dismissedRunIds: ReadonlySet<string>;
}

/**
 * Result_Chip rule (15.1, 15.2, 3.2): shown exactly when the latest Run is `done`, its `done` start time
 * is under 10 minutes old on the browser clock and its run id is not dismissed. A missing or unreadable
 * `done` time cannot be aged, so the chip is not shown. A browser clock behind the backend counts as age 0.
 */
export function showResultChip(input: ResultChipInput): boolean {
  const { run, nowMs, dismissedRunIds } = input;
  if (run === undefined || run.phase !== "done") return false;
  if (dismissedRunIds.has(run.runId)) return false;
  const doneAt = run.phaseStartedAt.done;
  if (doneAt === undefined) return false;
  const doneMs = Date.parse(doneAt);
  if (!Number.isFinite(doneMs)) return false;
  return Math.max(0, nowMs - doneMs) < RESULT_CHIP_MAX_AGE_MS;
}

/** What the step state reads of one incident; the live store maps its records to this (read only). */
export interface DrillIncidentInput {
  readonly id: string;
  readonly status: "open" | "closed";
  /** Source time of the alarm (ISO). */
  readonly occurredAt: string;
  /** Held timeline events, any order. */
  readonly events: readonly {
    readonly type: string;
    readonly at: string;
    readonly seq?: number;
    readonly channel?: unknown;
  }[];
}

export type DrillStep = 1 | 2 | 3;

export interface DrillStepState {
  /** The Drill_Incident, or undefined while none exists (16.2). */
  readonly incidentId?: string;
  /** Step 1 time: the `opened` event time, else the incident `occurredAt`. */
  readonly openedAt?: string;
  /** Step 2 time and channel, once the Drill_Incident has an `acked` event (16.3). */
  readonly ackedAt?: string;
  readonly ackChannel?: "web" | "phone";
  readonly step1Done: boolean;
  readonly step2Done: boolean;
  /** Step 3 is never done while `injecting` (16.4). */
  readonly step3Done: false;
  /** First step not done: 1 without incident, 2 without ack, else 3. */
  readonly currentStep: DrillStep;
}

function timeMs(iso: string | undefined): number {
  return iso === undefined ? Number.NaN : Date.parse(iso);
}

/**
 * Drill_Incident (16.2): the newest open incident whose `occurredAt` is not earlier than the `warming`
 * start of the Active_Run. Without a readable `warming` start there is none. Pure and read only.
 */
export function findDrillIncident(
  run: DrillRun | undefined,
  incidents: readonly DrillIncidentInput[],
): DrillIncidentInput | undefined {
  if (!isActiveRun(run)) return undefined;
  const warmingMs = timeMs(run.phaseStartedAt.warming);
  if (!Number.isFinite(warmingMs)) return undefined;
  let best: DrillIncidentInput | undefined;
  let bestMs = Number.NEGATIVE_INFINITY;
  for (const incident of incidents) {
    if (incident.status !== "open") continue;
    const ms = timeMs(incident.occurredAt);
    if (!Number.isFinite(ms) || ms < warmingMs) continue;
    if (best === undefined || ms > bestMs) {
      best = incident;
      bestMs = ms;
    }
  }
  return best;
}

/** Step state of the drill (16.2 to 16.5): one function for the chip label, the Step_List and the auto-open. */
export function drillStepState(
  run: DrillRun | undefined,
  incidents: readonly DrillIncidentInput[],
): DrillStepState {
  const incident = findDrillIncident(run, incidents);
  if (incident === undefined) {
    return { step1Done: false, step2Done: false, step3Done: false, currentStep: 1 };
  }
  const opened = incident.events.find((e) => e.type === "opened");
  const openedAt = opened?.at ?? incident.occurredAt;
  const ack = incident.events
    .filter((e) => e.type === "acked")
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0))[0];
  if (ack === undefined) {
    return { incidentId: incident.id, openedAt, step1Done: true, step2Done: false, step3Done: false, currentStep: 2 };
  }
  const channel = ack.channel === "web" || ack.channel === "phone" ? ack.channel : undefined;
  return {
    incidentId: incident.id,
    openedAt,
    ackedAt: ack.at,
    ...(channel === undefined ? {} : { ackChannel: channel }),
    step1Done: true,
    step2Done: true,
    step3Done: false,
    currentStep: 3,
  };
}

export interface DrillChipInput extends ControlLabelInput {
  /** Incidents as the store holds them (read only), for the step state. */
  readonly incidents: readonly DrillIncidentInput[];
}

export interface DrillChip {
  readonly text: string;
  /** Filled indigo variant: only at step 3 in `injecting` with `endRequested` empty (16.7). */
  readonly filled: boolean;
}

/**
 * Drill_Control chip (3.3 to 3.6, 3.9, 16.6, 16.7, 16.10). In `injecting` with an empty `endRequested`
 * the label follows the step; with `endRequested` set it is "Ending fault", no time, default variant.
 * Time in phase shows only for "Starting", "Waiting for alarm" and "Recovering".
 * Without an Active_Run the chip is the Start drill button, never filled.
 */
export function drillChip(input: DrillChipInput): DrillChip {
  const { run, scenarios, nowMs, narrow, incidents } = input;
  if (!isActiveRun(run)) return { text: drillText.startButton, filled: false };

  let label: string = drillText.phaseNames[run.phase];
  let withTime = run.phase !== "injecting";
  let filled = false;
  let ending = false;
  if (run.phase === "injecting") {
    if (endFaultView(run) === "ending") {
      label = drillText.chipLabels.endingFault;
      ending = true;
    } else {
      const step = drillStepState(run, incidents).currentStep;
      if (step === 1) {
        label = drillText.chipLabels.waitingForAlarm;
        withTime = true;
      } else if (step === 2) {
        label = drillText.chipLabels.acknowledge;
      } else {
        label = drillText.chipLabels.nextEndFault;
        filled = true;
      }
    }
  }

  if (narrow) {
    const text = ending ? drillText.chipLabels.endingFaultShort : fill(drillText.controlRunningShort, { phase: label });
    return { text, filled };
  }
  const seconds = withTime ? secondsInPhase(run, nowMs) : undefined;
  const time = seconds === undefined ? "" : formatDuration(seconds);
  const title = scenarios?.find((s) => s.id === run.scenarioId)?.title;
  const template = title === undefined ? drillText.controlRunningNoTitle : drillText.controlRunning;
  return { text: fill(template, { title: title ?? "", phase: label, time }).trim(), filled };
}

type ResultEndReason = NonNullable<DrillRun["endReason"]>;

export interface ResultTextView {
  readonly text: string;
  /** Alert colour of the Result_Popover: red only for `failed`, gray otherwise; `ended` has no alert (19.3 to 19.7). */
  readonly color: "red" | "gray" | undefined;
}

/**
 * Result_Popover text and alert colour (19.3 to 19.7). Only `fault_start_denied` has its own failed text;
 * any other `failure` value or none gives the generic failed text.
 */
export function resultText(endReason: ResultEndReason, failure?: DrillRun["failure"]): ResultTextView {
  switch (endReason) {
    case "ended":
      return { text: drillText.resultTexts.ended, color: undefined };
    case "max_duration":
      return { text: drillText.resultTexts.max_duration, color: "gray" };
    case "safety_alarm":
      return { text: drillText.resultTexts.safety_alarm, color: "gray" };
    case "failed":
      return {
        text: failure === "fault_start_denied" ? drillText.resultTexts.failedDenied : drillText.resultTexts.failed,
        color: "red",
      };
  }
}

/** Result_Chip reason label and text colour (19.1, 19.2): "Failed" is red, other labels default. */
export function resultReasonLabel(endReason: ResultEndReason): { readonly label: string; readonly red: boolean } {
  return { label: drillText.endReasons[endReason], red: endReason === "failed" };
}

/** What can fire once per run id (design "Transition record, auto-open and notification"). */
export type FiringKind = "faultNotice" | "step2Popover" | "failedResult";

/** Immutable record of what has fired in this tab: run id to the kinds already fired. */
export type FiringRecord = Readonly<Record<string, readonly FiringKind[]>>;

export const EMPTY_FIRING_RECORD: FiringRecord = {};

export function hasFired(record: FiringRecord, runId: string, kind: FiringKind): boolean {
  return record[runId]?.includes(kind) ?? false;
}

/** Returns a new record with `kind` marked for `runId`; the input is not changed. */
export function markFired(record: FiringRecord, runId: string, kind: FiringKind): FiringRecord {
  if (hasFired(record, runId, kind)) return record;
  return { ...record, [runId]: [...(record[runId] ?? []), kind] };
}

/** Popovers open only in a visible tab with no open dialog (15.6, 16.8). */
export interface PopoverGate {
  readonly tabVisible: boolean;
  readonly dialogOpen: boolean;
}

export interface ReadTransitionInput {
  /**
   * The previous applied drill read in this tab: `undefined` before the first applied read (that read
   * is the baseline and fires nothing, 14.3); `{ run: undefined }` when the previous state was no Run,
   * as for a Run first applied from a start reply.
   */
  readonly previous: { readonly run: DrillRun | undefined } | undefined;
  /** The Run of the read now applied, or undefined for none. */
  readonly next: DrillRun | undefined;
  readonly record: FiringRecord;
  readonly gate: PopoverGate;
}

export interface ReadTransitionResult {
  /** Show the fault-on notice (14.1). */
  readonly showNotice: boolean;
  /** Open the Result_Popover (15.6). */
  readonly openResultPopover: boolean;
  readonly record: FiringRecord;
}

/**
 * Checks an applied drill read against the previous one (14.1, 14.3, 15.6). The notice fires when a Run
 * reaches `injecting` from any other state; the Result_Popover opens when the same Run moves from active
 * to `done` with End_Reason `failed`, in a visible tab with no dialog open. Each fires once per run id.
 */
export function checkReadTransition(input: ReadTransitionInput): ReadTransitionResult {
  const { previous, next, gate } = input;
  let record = input.record;
  const none: ReadTransitionResult = { showNotice: false, openResultPopover: false, record };
  if (previous === undefined || next === undefined) return none;
  const before = previous.run;

  let showNotice = false;
  if (next.phase === "injecting" && before?.phase !== "injecting" && !hasFired(record, next.runId, "faultNotice")) {
    showNotice = true;
    record = markFired(record, next.runId, "faultNotice");
  }

  let openResultPopover = false;
  if (
    before !== undefined &&
    before.runId === next.runId &&
    isActiveRun(before) &&
    next.phase === "done" &&
    next.endReason === "failed" &&
    gate.tabVisible &&
    !gate.dialogOpen &&
    !hasFired(record, next.runId, "failedResult")
  ) {
    openResultPopover = true;
    record = markFired(record, next.runId, "failedResult");
  }
  return { showNotice, openResultPopover, record };
}

/** Step-2 baseline: taken once, then replaced on every evaluation. */
export interface StepBaseline {
  readonly step2Done: boolean;
}

export interface StepTransitionInput {
  /** `undefined` until the baseline is taken. */
  readonly baseline: StepBaseline | undefined;
  /** The first drill read has finished (applied or failed to apply). */
  readonly firstReadDone: boolean;
  /** The first load of the incident store has finished. */
  readonly firstStoreLoaded: boolean;
  readonly run: DrillRun | undefined;
  readonly step: DrillStepState;
  readonly record: FiringRecord;
  readonly gate: PopoverGate;
}

export interface StepTransitionResult {
  /** Open the Running_Popover (16.8). */
  readonly openRunningPopover: boolean;
  readonly baseline: StepBaseline | undefined;
  readonly record: FiringRecord;
}

/**
 * Evaluates the step-2 popover on a change of the step state (Run or incident store, 16.8). Without a
 * baseline it waits for both the first drill read and the first store load, then takes the baseline and
 * fires nothing, so an ack already present never fires (16.9). Afterwards it fires when step 2 goes from
 * not done to done while `injecting`, once per run id, in a visible tab with no dialog open.
 */
export function checkStepTransition(input: StepTransitionInput): StepTransitionResult {
  const { baseline, run, step, gate } = input;
  const record = input.record;
  if (baseline === undefined) {
    if (!input.firstReadDone || !input.firstStoreLoaded) return { openRunningPopover: false, baseline: undefined, record };
    return { openRunningPopover: false, baseline: { step2Done: step.step2Done }, record };
  }
  const next: StepBaseline = { step2Done: step.step2Done };
  if (
    !baseline.step2Done &&
    step.step2Done &&
    run !== undefined &&
    run.phase === "injecting" &&
    gate.tabVisible &&
    !gate.dialogOpen &&
    !hasFired(record, run.runId, "step2Popover")
  ) {
    return { openRunningPopover: true, baseline: next, record: markFired(record, run.runId, "step2Popover") };
  }
  return { openRunningPopover: false, baseline: next, record };
}
