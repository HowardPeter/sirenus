/**
 * Wire layer of the Drill_API (design "Wire layer"): one guard-and-mapper per route and the
 * error-code mapping. A reply of the wrong shape gives a `server` error; nothing here throws.
 * Unknown extra fields (such as `intro` and `kind`) are ignored. The wire shape is the one of
 * `drill-engine` 7.3 and 8.1; a wire `null` for `endReason` or `endRequested` becomes absent.
 */
import type {
  DrillEndReason,
  DrillError,
  DrillErrorKind,
  DrillFailure,
  DrillPhase,
  DrillResult,
  DrillRun,
  DrillScenario,
} from "../drill-source";

class WireError extends Error {}

function bad(): never {
  throw new WireError("wire shape");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function obj(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : bad();
}

function str(value: unknown): string {
  return typeof value === "string" ? value : bad();
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : bad();
}

function arr(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : bad();
}

const PHASES: readonly DrillPhase[] = ["warming", "injecting", "recovering", "done"];
const END_REASONS: readonly DrillEndReason[] = ["ended", "max_duration", "safety_alarm", "failed"];

const FAILURES: readonly DrillFailure[] = ["fault_start_denied", "fault_start_failed", "worker_error"];

/** Lenient: an unknown code or a wrong type is absent, never an error (18.2, 18.3). */
function failure(value: unknown): DrillFailure | undefined {
  return FAILURES.find((f) => f === value);
}

function phase(value: unknown): DrillPhase {
  return PHASES.find((p) => p === value) ?? bad();
}

function endReason(value: unknown): DrillEndReason {
  return END_REASONS.find((r) => r === value) ?? bad();
}

function guarded<T>(map: () => T): DrillResult<T> {
  try {
    return { ok: true, value: map() };
  } catch {
    return { ok: false, error: { kind: "server" } };
  }
}

function scenario(raw: unknown): DrillScenario {
  const item = obj(raw);
  const pm = obj(item["postmortem"]);
  return {
    id: str(item["id"]),
    order: num(item["order"]),
    title: str(item["title"]),
    postmortem: { company: str(pm["company"]), date: str(pm["date"]), url: str(pm["url"]) },
    breaks: str(item["breaks"]),
    story: str(item["story"]),
    maxDurationSeconds: num(item["maxDurationSeconds"]),
  };
}

function run(raw: unknown): DrillRun {
  const item = obj(raw);
  const started = obj(item["phaseStartedAt"]);
  const phaseStartedAt: Partial<Record<DrillPhase, string>> = {};
  for (const p of PHASES) {
    if (started[p] !== undefined) phaseStartedAt[p] = str(started[p]);
  }
  const reason = item["endReason"];
  const requested = item["endRequested"];
  const failureCode = failure(item["failure"]);
  return {
    runId: str(item["runId"]),
    scenarioId: str(item["scenarioId"]),
    phase: phase(item["phase"]),
    ...(reason === null || reason === undefined ? {} : { endReason: endReason(reason) }),
    ...(failureCode === undefined ? {} : { failure: failureCode }),
    phaseStartedAt,
    ...(requested === null || requested === undefined ? {} : { endRequested: str(requested) }),
    latestFaultEnd: str(item["latestFaultEnd"]),
    pageAlarmArn: str(item["pageAlarmArn"]),
    settling: item["settling"] === true,
  };
}

/** Scenarios reply: `{ scenarios: [...] }`. */
export function decodeScenarios(body: unknown): DrillResult<readonly DrillScenario[]> {
  return guarded(() => arr(obj(body)["scenarios"]).map(scenario));
}

/** Latest runs reply: `{ runs: [...] }`, newest first. */
export function decodeRuns(body: unknown): DrillResult<readonly DrillRun[]> {
  return guarded(() => arr(obj(body)["runs"]).map(run));
}

/** Start and End replies: one Run. */
export function decodeRun(body: unknown): DrillResult<DrillRun> {
  return guarded(() => run(body));
}

const ERROR_CODES: readonly DrillErrorKind[] = [
  "busy",
  "alarm_active",
  "daily_limit",
  "unknown_scenario",
  "not_found",
];

/**
 * Maps an error reply by the body `code` alone (9.6). A missing or unknown code, an unparsable
 * body and a 403 are `server` (9.7). A 401 is handled by the caller before this is used.
 */
export function mapDrillError(status: number, body: unknown): DrillError {
  if (status === 403 || !isRecord(body)) return { kind: "server" };
  const kind = ERROR_CODES.find((c) => c === body["code"]);
  return { kind: kind ?? "server" };
}

/** The `server` error for a network failure or a failed JSON parse (9.2, 9.3). */
export const SERVER_ERROR: DrillError = { kind: "server" };
