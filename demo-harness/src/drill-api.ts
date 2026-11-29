// Drill_API: one handler for the JWT routes (/v0/web/drills...) and the IAM routes (/v0/drills...).
// The route family sets the Channel; claims are never read and no group is checked (7.2, 9.2, 9.3).
// To add a route, add a row to ROUTES and a case in `dispatch`.
import { randomBytes } from "node:crypto";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { checkScenarioAlarms, getPageAlarmStates, parsePageAlarms, type AlarmState, type PageAlarm } from "./drill/alarms.js";
import {
  enterPhase,
  newRunRecord,
  toRunReply,
  withEndReason,
  type Channel,
  type RunRecord,
} from "./drill/run.js";
import { SCENARIOS, getScenario, listScenarios, type Scenario } from "./drill/scenarios.js";
import {
  acquireLock,
  createStoreCtx,
  getRun,
  incrementDay,
  listRuns,
  putRun,
  releaseLock,
  requestEnd,
  saveRun,
  type StoreCtx,
} from "./drill/store.js";
import { json } from "./lib/http.js";

export const DEFAULT_DAILY_LIMIT = 20;

/** Stable error codes (7.7), plus `internal` for anything unexpected. */
export type ErrorCode = "busy" | "alarm_active" | "daily_limit" | "unknown_scenario" | "not_found" | "unavailable" | "internal";

export interface ApiDeps {
  store: StoreCtx;
  /** State of every page alarm, by key. */
  pageAlarms: () => Promise<Record<string, AlarmState>>;
  /** Starts the state machine; `name` is the run id. */
  startExecution: (name: string, input: { runId: string }) => Promise<void>;
  /** Page alarms by key; a scenario names its alarm in `pageAlarm`. */
  alarms: Record<string, PageAlarm>;
  dailyLimit: number;
  scenario?: (id: string) => Scenario | undefined;
  /** Intro audio: the raw Voice_Config JSON (undefined when missing) and a Polly client. Both optional: no intro without them. */
  voiceConfig?: () => Promise<string | undefined>;
  polly?: PollyLike;
  now?: () => Date;
  newRunId?: (now: Date) => string;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

/** The part of the Polly client the intro route uses. */
export interface PollyLike {
  send(cmd: SynthesizeSpeechCommand): Promise<{ AudioStream?: { transformToByteArray(): Promise<Uint8Array> } }>;
}

type Op = "start" | "end" | "scenarios" | "intro" | "list" | "get";
interface Route {
  channel: Channel;
  op: Op;
  runId?: string;
  scenarioId?: string;
}

/** Route families: the prefix decides the Channel. */
const FAMILIES: readonly { prefix: string; channel: Channel }[] = [
  { prefix: "/v0/web/drills", channel: "web" },
  { prefix: "/v0/drills", channel: "script" },
];

/** Paths below the family prefix. Order matters: put fixed paths before `/{runId}`. */
const ROUTES: readonly { method: string; path: RegExp; op: Op }[] = [
  { method: "POST", path: /^$/, op: "start" },
  { method: "POST", path: /^\/([^/]+)\/end$/, op: "end" },
  { method: "GET", path: /^$/, op: "list" },
  { method: "GET", path: /^\/scenarios$/, op: "scenarios" },
  { method: "GET", path: /^\/scenarios\/([^/]+)\/intro$/, op: "intro" },
  { method: "GET", path: /^\/([^/]+)$/, op: "get" },
];

function resolveRoute(event: APIGatewayProxyEventV2): Route | null {
  const method = event.requestContext?.http?.method ?? event.routeKey?.split(" ")[0] ?? "";
  const path = (event.rawPath ?? "").replace(/\/+$/, "");
  for (const { prefix, channel } of FAMILIES) {
    if (path !== prefix && !path.startsWith(`${prefix}/`)) continue;
    const rest = path.slice(prefix.length);
    for (const r of ROUTES) {
      if (r.method !== method) continue;
      const m = r.path.exec(rest);
      if (!m) continue;
      const param = m[1] === undefined ? undefined : safeDecode(m[1]);
      return r.op === "intro" ? { channel, op: r.op, scenarioId: param } : { channel, op: r.op, runId: param };
    }
  }
  return null;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const MESSAGES: Record<ErrorCode, string> = {
  busy: "A drill is already running.",
  alarm_active: "A page alarm is already firing.",
  daily_limit: "The daily drill limit has been reached.",
  unknown_scenario: "Unknown scenario.",
  not_found: "Not found.",
  unavailable: "Intro audio is unavailable.",
  internal: "Internal error.",
};

function refuse(status: number, code: ErrorCode): APIGatewayProxyResultV2 {
  return json(status, { code, message: MESSAGES[code] });
}

/** Time-sortable run id: UTC time, then random hex. Also valid as a Step Functions execution name. */
export function defaultRunId(now: Date): string {
  const t = now.toISOString().replace(/[-:.]/g, "");
  return `${t}-${randomBytes(4).toString("hex")}`;
}

function parseBody(event: APIGatewayProxyEventV2): Record<string, unknown> {
  if (!event.body) return {};
  try {
    const text = event.isBase64Encoded ? Buffer.from(event.body, "base64").toString("utf8") : event.body;
    const v: unknown = JSON.parse(text);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Local parse of the core Voice_Config JSON (voiceId + engine). Not imported from services/. */
function parseVoice(raw: string | undefined): { voiceId: string; engine: string } | undefined {
  if (typeof raw !== "string") return undefined;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v !== "object" || v === null || Array.isArray(v)) return undefined;
    const { voiceId, engine } = v as Record<string, unknown>;
    return typeof voiceId === "string" && voiceId !== "" && typeof engine === "string" && engine !== ""
      ? { voiceId, engine }
      : undefined;
  } catch {
    return undefined;
  }
}

export function createApi(deps: ApiDeps) {
  const clock = deps.now ?? (() => new Date());
  const lookup = deps.scenario ?? getScenario;
  const newRunId = deps.newRunId ?? defaultRunId;
  const log = deps.log ?? (() => {});

  /** Start sequence (design: Start sequence, race-safe). Each step undoes the earlier ones on failure. */
  async function start(channel: Channel, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
    const body = parseBody(event);
    const scenarioId = typeof body.scenarioId === "string" ? body.scenarioId : "";
    const scenario = lookup(scenarioId);
    if (!scenario) return refuse(400, "unknown_scenario");

    if (Object.values(await deps.pageAlarms()).includes("ALARM")) return refuse(409, "alarm_active");

    const now = clock();
    const runId = newRunId(now);
    // The lock is the only guard against two simultaneous starts (2.6).
    if (!(await acquireLock(deps.store, runId, now))) return refuse(409, "busy");

    let run: RunRecord;
    try {
      // After the lock, so a refused `busy` start never spends a daily slot (2.2, 2.4).
      if (!(await incrementDay(deps.store, now, deps.dailyLimit))) {
        await releaseLock(deps.store, runId);
        return refuse(429, "daily_limit");
      }
      run = newRunRecord({
        runId,
        scenarioId: scenario.id,
        channel,
        pageAlarmArn: (deps.alarms[scenario.pageAlarm] as PageAlarm).arn,
        maxDurationSeconds: scenario.maxDurationSeconds,
        now,
      });
      await putRun(deps.store, run);
    } catch (err) {
      await releaseLock(deps.store, runId).catch(() => {});
      throw err;
    }

    try {
      await deps.startExecution(runId, { runId });
    } catch (err) {
      log("drill_start_failed", { runId, error: err instanceof Error ? err.message : String(err) });
      // Mark failed and free the lock; attempt both even if the first fails (2.7).
      await saveRun(deps.store, run, withEndReason(enterPhase(run, "done", clock()), "failed")).catch(() => {});
      await releaseLock(deps.store, runId).catch(() => {});
      return refuse(500, "internal");
    }
    log("drill_started", { runId, scenarioId: scenario.id, channel });
    return json(202, toRunReply(run, clock()));
  }

  const introCache = new Map<string, string>();

  /** Intro audio (8.2 to 8.5): Polly with the core voice, cached per scenario, base64 audio/mpeg. */
  async function intro(scenarioId: string): Promise<APIGatewayProxyResultV2> {
    const scenario = lookup(scenarioId);
    if (!scenario) return refuse(404, "not_found");
    let audio = introCache.get(scenario.id);
    if (audio === undefined) {
      try {
        const voice = parseVoice(await deps.voiceConfig?.());
        if (!voice || !deps.polly) throw new Error("voice unavailable");
        const out = await deps.polly.send(
          new SynthesizeSpeechCommand({
            Text: scenario.intro,
            TextType: "text",
            OutputFormat: "mp3",
            VoiceId: voice.voiceId as never,
            Engine: voice.engine as never,
          }),
        );
        const bytes = await out.AudioStream?.transformToByteArray();
        if (!bytes || bytes.length === 0) throw new Error("empty audio");
        audio = Buffer.from(bytes).toString("base64");
      } catch (err) {
        log("drill_intro_unavailable", { scenarioId: scenario.id, error: err instanceof Error ? err.name : "unknown" });
        return refuse(502, "unavailable");
      }
      introCache.set(scenario.id, audio);
    }
    return { statusCode: 200, headers: { "Content-Type": "audio/mpeg" }, body: audio, isBase64Encoded: true };
  }

  /** End fault: accepted only in `warming` or `injecting`; otherwise the run is returned unchanged (5.3). */
  async function end(runId: string): Promise<APIGatewayProxyResultV2> {
    const out = await requestEnd(deps.store, runId, clock());
    if (out.outcome === "not_found") return refuse(404, "not_found");
    log("drill_end_requested", { runId, outcome: out.outcome, phase: out.run.phase });
    return json(200, toRunReply(out.run, clock()));
  }

  async function list(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
    const raw = event.queryStringParameters?.limit;
    const limit = raw === undefined || raw.trim() === "" ? undefined : Number(raw);
    const now = clock();
    const runs = await listRuns(deps.store, now, limit);
    return json(200, { runs: runs.map((r) => toRunReply(r, now)) });
  }

  async function get(runId: string): Promise<APIGatewayProxyResultV2> {
    const run = await getRun(deps.store, runId);
    return run ? json(200, toRunReply(run, clock())) : refuse(404, "not_found");
  }

  async function dispatch(route: Route, event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
    switch (route.op) {
      case "start":
        return start(route.channel, event);
      case "end":
        return end(route.runId as string);
      case "scenarios":
        return json(200, { scenarios: listScenarios() });
      case "intro":
        return intro(route.scenarioId as string);
      case "list":
        return list(event);
      case "get":
        return get(route.runId as string);
    }
  }

  return {
    async handle(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
      const route = resolveRoute(event);
      if (!route) return refuse(404, "not_found");
      try {
        return await dispatch(route, event);
      } catch (err) {
        // No stack and no AWS message in the reply (design: Error Handling).
        log("drill_api_error", { op: route.op, error: err instanceof Error ? err.name : "unknown" });
        return refuse(500, "internal");
      }
    },
  };
}

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

function dailyLimitFromEnv(): number {
  const n = Number(process.env.DRILL_DAILY_LIMIT);
  return process.env.DRILL_DAILY_LIMIT && Number.isInteger(n) && n >= 0 ? n : DEFAULT_DAILY_LIMIT;
}

let cached: ReturnType<typeof createApi> | undefined;

function wire(): ReturnType<typeof createApi> {
  const sfn = new SFNClient({});
  const stateMachineArn = requireEnv("STATE_MACHINE_ARN");
  const cw = new CloudWatchClient({});
  const alarms = parsePageAlarms();
  checkScenarioAlarms(SCENARIOS, alarms);
  const ssm = new SSMClient({});
  const polly = new PollyClient({});
  const voiceParam = process.env.VOICE_PARAM;
  return createApi({
    store: createStoreCtx(),
    pageAlarms: () => getPageAlarmStates(alarms, cw as never),
    startExecution: async (name, input) => {
      await sfn.send(new StartExecutionCommand({ stateMachineArn, name, input: JSON.stringify(input) }));
    },
    voiceConfig: async () => {
      if (!voiceParam) return undefined;
      const out = await ssm.send(new GetParameterCommand({ Name: voiceParam, WithDecryption: true }));
      return out.Parameter?.Value;
    },
    polly,
    alarms,
    dailyLimit: dailyLimitFromEnv(),
    log: (msg, fields) => console.log(JSON.stringify({ msg, ...fields })),
  });
}

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  try {
    cached ??= wire();
  } catch (err) {
    console.log(JSON.stringify({ msg: "drill_api_config_error", error: err instanceof Error ? err.message : "unknown" }));
    return refuse(500, "internal");
  }
  return cached.handle(event);
}
