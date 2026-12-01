/**
 * The DrillSource seam (design "A separate DrillSource", requirements 1.8, 9.5).
 * The drill state reads Drill_Scenarios and Runs and sends start and end only through this
 * interface. Types are web-owned and mapped from the `drill-engine` replies
 * (`demo-harness/tests/golden/`); they are not the wire shape.
 */
import { createContext, createElement, useContext, type ReactNode } from "react";

export type DrillPhase = "warming" | "injecting" | "recovering" | "done";
export type DrillEndReason = "ended" | "max_duration" | "safety_alarm" | "failed";

export type DrillFailure = "fault_start_denied" | "fault_start_failed" | "worker_error";

/** One Drill_Scenario (`drill-engine` 8.1). `intro` and `kind` are not needed by the web. */
export interface DrillScenario {
  readonly id: string;
  readonly order: number;
  readonly title: string;
  readonly postmortem: { readonly company: string; readonly date: string; readonly url: string };
  readonly breaks: string;
  readonly story: string;
  readonly maxDurationSeconds: number;
}

/** One Run (`drill-engine` 7.3). Absent optional fields stay absent; a wire `null` is mapped to absent. */
export interface DrillRun {
  readonly runId: string;
  readonly scenarioId: string;
  readonly phase: DrillPhase;
  readonly endReason?: DrillEndReason;
  /** Optional failure code; absent when missing, unknown or of the wrong type (18.1 to 18.3). */
  readonly failure?: DrillFailure;
  /** Start time (ISO) of each Phase that has begun. */
  readonly phaseStartedAt: Readonly<Partial<Record<DrillPhase, string>>>;
  /** Time End_Fault was accepted. */
  readonly endRequested?: string;
  readonly latestFaultEnd: string;
  readonly pageAlarmArn: string;
  /** True while a finished run still waits for its page alarm to return to OK; Start drill is off then. */
  readonly settling: boolean;
}

/**
 * Error kinds are chosen by the body `code` alone (9.6, 9.7); a 403, a network failure and any unknown code are `server`.
 * `unauthorized` is set only by the live source when a 401 could not be renewed (9.8); the session already shows its sign-in notice.
 */
export type DrillErrorKind =
  | "busy"
  | "alarm_active"
  | "daily_limit"
  | "unknown_scenario"
  | "not_found"
  | "unauthorized"
  | "server";

export interface DrillError {
  readonly kind: DrillErrorKind;
}

export type DrillResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: DrillError };

export interface DrillSource {
  listScenarios(): Promise<DrillResult<readonly DrillScenario[]>>;
  /** Latest Runs, newest first, the active Run first (`drill-engine` 7.4). */
  listRuns(query: { limit: number }): Promise<DrillResult<readonly DrillRun[]>>;
  /** Accepted start: the new Run. */
  start(scenarioId: string): Promise<DrillResult<DrillRun>>;
  /** Returns the current Run, also when it is already `recovering` or `done`. */
  end(runId: string): Promise<DrillResult<DrillRun>>;
  /**
   * Intro audio of a Drill_Scenario (`GET .../scenarios/{id}/intro`, audio/mpeg), or undefined on any
   * failure. Optional: a source without it plays no intro (owner request, outside this spec).
   */
  introAudio?(scenarioId: string): Promise<Blob | undefined>;
}

const DrillSourceContext = createContext<DrillSource | undefined>(undefined);

export function DrillSourceProvider(props: { readonly source: DrillSource; readonly children?: ReactNode }) {
  return createElement(DrillSourceContext.Provider, { value: props.source }, props.children);
}

export function useDrillSource(): DrillSource {
  const source = useContext(DrillSourceContext);
  if (source === undefined) throw new Error("useDrillSource needs a DrillSourceProvider");
  return source;
}
