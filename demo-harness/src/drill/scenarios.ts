// Scenario files: load, shape check, lookup and list reply (requirements 1 and 8.1).
// Content rules (text length, no angle brackets) are pinned by tests/scenarios/scenarios.test.ts.
import theRegex from "../../scenarios/the-regex.json" with { type: "json" };
import theSlowMorning from "../../scenarios/the-slow-morning.json" with { type: "json" };

export interface FisAction {
  name: string;
  action: string;
  duration: string;
  parameters: Record<string, string>;
  startAfter?: string[];
}

export type Fault =
  | { kind: "fis"; actions: FisAction[] }
  | { kind: "flag"; mode: string; rate: number; latencyMs?: number };

export interface Scenario {
  id: string;
  order: number;
  title: string;
  postmortem: { company: string; date: string; url: string };
  breaks: string;
  story: string;
  intro: string;
  maxDurationSeconds: number;
  /** Key into `PAGE_ALARMS`: the page alarm this scenario trips. */
  pageAlarm: string;
  fault: Fault;
}

/** Scenario list item: every field except the fault parameters and `pageAlarm`, plus `kind`. */
export type ScenarioListItem = Omit<Scenario, "fault" | "pageAlarm"> & { kind: Fault["kind"] };

const DURATION = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/;

/** Seconds in an ISO 8601 time duration such as PT10M. Throws on anything else. */
export function durationSeconds(iso: string): number {
  const m = DURATION.exec(iso);
  if (!m || iso === "PT") throw new Error(`invalid duration: ${iso}`);
  return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0);
}

/** Total length of an FIS experiment: the latest end of its chained actions. */
export function fisTotalSeconds(actions: FisAction[]): number {
  const ends = new Map<string, number>();
  const endOf = (name: string, seen: string[]): number => {
    const known = ends.get(name);
    if (known !== undefined) return known;
    if (seen.includes(name)) throw new Error(`startAfter cycle at ${name}`);
    const a = actions.find((x) => x.name === name);
    if (!a) throw new Error(`startAfter names unknown action: ${name}`);
    const start = Math.max(0, ...(a.startAfter ?? []).map((n) => endOf(n, [...seen, name])));
    const end = start + durationSeconds(a.duration);
    ends.set(name, end);
    return end;
  };
  return Math.max(0, ...actions.map((a) => endOf(a.name, [])));
}

function fail(id: string, msg: string): never {
  throw new Error(`scenario ${id}: ${msg}`);
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(id: string, o: Record<string, unknown>, key: string): string {
  const v = o[key];
  if (typeof v !== "string" || v.trim() === "") fail(id, `${key} must be a non-empty string`);
  return v;
}

function parseFault(id: string, raw: unknown, maxDurationSeconds: number): Fault {
  if (!isObj(raw)) return fail(id, "fault must be an object");
  if (raw.kind === "fis") {
    if (!Array.isArray(raw.actions) || raw.actions.length === 0) fail(id, "fis fault needs actions");
    const actions = raw.actions.map((a: unknown, i: number): FisAction => {
      if (!isObj(a)) return fail(id, `actions[${i}] must be an object`);
      const params = a.parameters;
      if (!isObj(params) || Object.values(params).some((v) => typeof v !== "string")) {
        fail(id, `actions[${i}].parameters must map strings to strings`);
      }
      const after = a.startAfter;
      if (after !== undefined && (!Array.isArray(after) || after.some((n) => typeof n !== "string"))) {
        fail(id, `actions[${i}].startAfter must be a list of names`);
      }
      const duration = str(id, a, "duration");
      durationSeconds(duration);
      const action: FisAction = {
        name: str(id, a, "name"),
        action: str(id, a, "action"),
        duration,
        parameters: params as Record<string, string>,
      };
      if (after !== undefined) action.startAfter = after as string[];
      return action;
    });
    if (new Set(actions.map((a) => a.name)).size !== actions.length) fail(id, "action names must be unique");
    if (fisTotalSeconds(actions) !== maxDurationSeconds) {
      fail(id, "maxDurationSeconds must equal the experiment's total length");
    }
    return { kind: "fis", actions };
  }
  if (raw.kind === "flag") {
    const rate = raw.rate;
    if (typeof rate !== "number" || rate < 0 || rate > 1) fail(id, "flag rate must be a number from 0 to 1");
    const lat = raw.latencyMs;
    if (lat !== undefined && (typeof lat !== "number" || lat < 0)) fail(id, "latencyMs must be a number >= 0");
    const fault: Fault = { kind: "flag", mode: str(id, raw, "mode"), rate };
    if (lat !== undefined) fault.latencyMs = lat;
    return fault;
  }
  return fail(id, "fault.kind must be fis or flag");
}

/** Check the shape of one parsed scenario file. Throws a message naming the scenario. */
export function parseScenario(raw: unknown): Scenario {
  if (!isObj(raw)) throw new Error("scenario must be an object");
  const id = typeof raw.id === "string" && raw.id !== "" ? raw.id : "(no id)";
  str(id, raw, "id");
  if (!Number.isInteger(raw.order)) fail(id, "order must be an integer");
  const pm = raw.postmortem;
  if (!isObj(pm)) return fail(id, "postmortem must be an object");
  const url = str(id, pm, "url");
  if (!url.startsWith("https://")) fail(id, "postmortem.url must be https");
  const md = raw.maxDurationSeconds;
  if (typeof md !== "number" || !Number.isInteger(md) || md <= 0) {
    fail(id, "maxDurationSeconds must be a positive integer");
  }
  return {
    id,
    order: raw.order as number,
    title: str(id, raw, "title"),
    postmortem: { company: str(id, pm, "company"), date: str(id, pm, "date"), url },
    breaks: str(id, raw, "breaks"),
    story: str(id, raw, "story"),
    intro: str(id, raw, "intro"),
    maxDurationSeconds: md,
    pageAlarm: str(id, raw, "pageAlarm"),
    fault: parseFault(id, raw.fault, md),
  };
}

/** Parse every file and check that ids and `order` values are unique. Sorted by `order`. */
export function loadScenarios(raws: unknown[]): Scenario[] {
  const list = raws.map(parseScenario);
  if (new Set(list.map((s) => s.id)).size !== list.length) throw new Error("scenario ids must be unique");
  if (new Set(list.map((s) => s.order)).size !== list.length) throw new Error("scenario order values must be unique");
  return list.sort((a, b) => a.order - b.order);
}

// Add each new scenario file here (tasks 8.1 and 8.2).
export const SCENARIOS: readonly Scenario[] = loadScenarios([theRegex, theSlowMorning]);

export function getScenario(id: string): Scenario | undefined {
  return SCENARIOS.find((s) => s.id === id);
}

/** Reply for the scenario list route: no fault parameters, ordered by `order`. */
export function listScenarios(scenarios: readonly Scenario[] = SCENARIOS): ScenarioListItem[] {
  return scenarios.map(({ fault, pageAlarm: _pageAlarm, ...rest }) => ({ ...rest, kind: fault.kind }));
}
