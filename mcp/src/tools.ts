import { randomUUID } from "node:crypto";
import type { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { z } from "zod";
import { callMode, ConfigError, requireStrings, type OutputsLoader } from "./config.js";
import {
  buildOpenEvent,
  buildResolveEvent,
  dedupKeyFor,
  DEFAULT_OPEN_SUMMARY,
} from "./events.js";
import type { Signer } from "./signer.js";
import { openIncidentId, readTimeline } from "./table.js";

export interface ToolResult {
  [key: string]: unknown;
  content: { type: "text"; text: string }[];
  isError?: boolean;
}

/** Everything a handler touches outside itself, so tests can replace it. */
export interface Deps {
  readonly loadOutputs: OutputsLoader;
  readonly fetch: typeof fetch;
  readonly sign: Signer;
  /** Built only when a tool needs the table, so the server starts without AWS. */
  readonly db: () => DynamoDBDocumentClient;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => Date;
  readonly newId: () => string;
}

export const defaultClock = {
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  now: () => new Date(),
  newId: () => randomUUID(),
};

const LOCK_POLL_ATTEMPTS = 11; // first read now, then 10 more, 1 s apart: up to 10 s
const ACK_RETRIES = 5;
const RETRY_MS = 1000;

// Schema limits of contracts/incident-event/v0: summary 1..140 printable, no < or >.
export const triggerInput = {
  level: z.union([z.literal(1), z.literal(2)]).default(2).describe("Severity: 1 = Whisper, 2 = Awake (page). Default 2."),
  summary: z
    .string()
    .min(1)
    .max(140)
    .regex(/^[\x20-\x7e]+$/, "printable ASCII only")
    .regex(/^[^<>]+$/, "no < or >")
    .optional()
    .describe("One plain line, up to 140 characters."),
  confirmRealCall: z.boolean().optional().describe("Must be true when the core's call_mode is real."),
};
export const timelineInput = { incidentId: z.string().min(1).max(128) };
export const ackInput = {
  incidentId: z.string().min(1).max(128),
  channel: z.enum(["web", "phone"]).default("web"),
};
export const resolveInput = { dedupKey: z.string().min(1).max(128) };

const ok = (value: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(value) }] });
const fail = (value: Record<string, unknown>): ToolResult => ({
  isError: true,
  content: [{ type: "text", text: JSON.stringify(value) }],
});

/** Error text for the caller. Credential problems get a constant message; nothing else is echoed from them. */
function describeError(error: unknown): ToolResult {
  if (error instanceof ConfigError) return fail({ error: "config", message: error.message });
  const name = error instanceof Error ? error.name : "Error";
  if (name === "CredentialsProviderError") {
    return fail({ error: "credentials", message: "AWS credentials unavailable from the default chain" });
  }
  const message = error instanceof Error ? error.message.slice(0, 300) : "unknown error";
  return fail({ error: name, message });
}

async function guarded(run: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await run();
  } catch (error) {
    return describeError(error);
  }
}

interface Posted {
  readonly status: number;
  readonly body: unknown;
}

/** Signs and POSTs JSON. The response body is parsed if it is JSON, else kept as text. */
async function postSigned(deps: Deps, url: string, payload: unknown): Promise<Posted> {
  const target = new URL(url);
  const body = JSON.stringify(payload);
  const headers = await deps.sign({ url: target, body });
  const res = await deps.fetch(target, { method: "POST", headers: { ...headers }, body });
  const text = await res.text();
  let parsed: unknown = text;
  try {
    parsed = text === "" ? null : JSON.parse(text);
  } catch {
    /* keep text */
  }
  return { status: res.status, body: parsed };
}

export function triggerIncident(deps: Deps, input: { level?: 1 | 2; summary?: string; confirmRealCall?: boolean }) {
  return guarded(async () => {
    const outputs = deps.loadOutputs();
    const { ingest_url, table_name } = requireStrings(outputs, ["ingest_url", "table_name"]);
    const mode = callMode(outputs);
    // Neither stub nor real (missing or unknown) is never treated as stub: no request is sent (2.7).
    if (mode === undefined) throw new ConfigError("missing or invalid key in core outputs: call_mode (expected stub or real)");
    if (mode === "real" && input.confirmRealCall !== true) {
      return fail({
        error: "real_call_not_confirmed",
        message: "call_mode is real: this places a real phone call. Call again with confirmRealCall: true.",
      });
    }
    const dedupKey = dedupKeyFor(deps.newId());
    const event = buildOpenEvent({
      eventId: deps.newId(),
      dedupKey,
      level: input.level ?? 2,
      summary: input.summary ?? DEFAULT_OPEN_SUMMARY,
      now: deps.now(),
    });
    const res = await postSigned(deps, ingest_url, event);
    if (res.status !== 202) {
      return fail({ error: "ingest_rejected", httpStatus: res.status, body: res.body, dedupKey });
    }
    const db = deps.db();
    for (let attempt = 1; attempt <= LOCK_POLL_ATTEMPTS; attempt++) {
      const incidentId = await openIncidentId(db, table_name, dedupKey);
      if (incidentId !== undefined) return ok({ incidentId, dedupKey, httpStatus: res.status });
      if (attempt < LOCK_POLL_ATTEMPTS) await deps.sleep(RETRY_MS);
    }
    return fail({ error: "incident_not_opened", message: "no open incident after 10 s", dedupKey, httpStatus: res.status });
  });
}

export function getTimeline(deps: Deps, input: { incidentId: string }) {
  return guarded(async () => {
    const { table_name } = requireStrings(deps.loadOutputs(), ["table_name"]);
    return ok(await readTimeline(deps.db(), table_name, input.incidentId));
  });
}

export function ackIncident(deps: Deps, input: { incidentId: string; channel?: "web" | "phone" }) {
  return guarded(async () => {
    const { ack_url } = requireStrings(deps.loadOutputs(), ["ack_url"]);
    const payload = { incidentId: input.incidentId, channel: input.channel ?? "web" };
    let res = await postSigned(deps, ack_url, payload);
    for (let retry = 1; retry <= ACK_RETRIES && isNotWaiting(res); retry++) {
      await deps.sleep(RETRY_MS);
      res = await postSigned(deps, ack_url, payload);
    }
    const body = res.body !== null && typeof res.body === "object" ? (res.body as Record<string, unknown>) : { body: res.body };
    const result = { httpStatus: res.status, ...body };
    return res.status >= 200 && res.status < 300 ? ok(result) : fail({ error: "ack_rejected", ...result });
  });
}

function isNotWaiting(res: Posted): boolean {
  return res.status === 409 && (res.body as { result?: unknown } | null)?.result === "not_waiting";
}

export function resolveIncident(deps: Deps, input: { dedupKey: string }) {
  return guarded(async () => {
    const { ingest_url } = requireStrings(deps.loadOutputs(), ["ingest_url"]);
    const event = buildResolveEvent({ eventId: deps.newId(), dedupKey: input.dedupKey, now: deps.now() });
    const res = await postSigned(deps, ingest_url, event);
    if (res.status !== 202) return fail({ error: "resolve_rejected", httpStatus: res.status, body: res.body });
    return ok({ httpStatus: res.status });
  });
}
