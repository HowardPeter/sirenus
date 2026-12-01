// Audio_Handler of the virtual phone (spec virtual-phone, design "Audio_Handler", 9.1 to 9.3, 9.5).
// GET /v0/web/operator-audio/{incidentId}/{tier}: the Call_Audio of the Current_Call, as base64 MP3.
// Demo prop: reads the core table (read only), writes nothing, reads no roster and no phone number.
// Imports from services/shared only (pure modules); nothing in services/ imports this file.
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { PollyClient, SynthesizeSpeechCommand } from "@aws-sdk/client-polly";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import type { APIGatewayProxyEventV2, APIGatewayProxyResultV2 } from "aws-lambda";
import { buildScript, type ScriptLevel, type ScriptTier } from "../../services/shared/operator-script.js";
import { parseVoiceConfig } from "../../services/shared/operator-voice.js";
import { json } from "./lib/http.js";

/** Most entries the in-memory cache keeps; the oldest goes first. */
export const CACHE_LIMIT = 20;

const ROUTE = /^\/v0\/web\/operator-audio\/([^/]+)\/([^/]+)$/;
const TIMELINE_PREFIX = "E#";
const ENDING_TYPES: ReadonlySet<string> = new Set(["acked", "escalated", "unacknowledged", "closed"]);

type Item = Record<string, unknown>;

/** Read-only view of the core table. */
export interface AudioStore {
  getIncident(incidentId: string): Promise<Item | undefined>;
  /** Timeline events of the incident in sequence order. */
  listTimeline(incidentId: string): Promise<Item[]>;
}

/** Speech: SSML in, MP3 bytes out. Throws on failure. */
export interface Synthesizer {
  synthesize(ssml: string, voice: { voiceId: string; engine: string }): Promise<Uint8Array>;
}

export interface AudioDeps {
  store: AudioStore;
  synth: Synthesizer;
  /** Raw Voice_Config JSON, or undefined when missing. */
  voiceConfig: () => Promise<string | undefined>;
  log?: (msg: string, fields: Record<string, unknown>) => void;
}

type Code = "not_found" | "no_current_call" | "unavailable";

function refuse(status: number, error: Code): APIGatewayProxyResultV2 {
  return json(status, { error });
}

function levelOf(value: unknown): ScriptLevel {
  return value === 0 || value === 1 || value === 2 || value === 3 ? value : 2;
}

function parseTier(raw: string): ScriptTier | undefined {
  return raw === "1" ? 1 : raw === "2" ? 2 : undefined;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** The latest `call_requested` of the Tier with no later acked, escalated, unacknowledged or closed event. */
function currentCall(events: readonly Item[], tier: ScriptTier): Item | undefined {
  let call: Item | undefined;
  for (const e of events) {
    if (e["type"] === "call_requested" && e["tier"] === tier) call = e;
    else if (call !== undefined && typeof e["type"] === "string" && ENDING_TYPES.has(e["type"])) call = undefined;
  }
  return call;
}

export function createAudioHandler(deps: AudioDeps) {
  const log = deps.log ?? (() => {});
  const cache = new Map<string, string>();

  function remember(key: string, audio: string): void {
    cache.set(key, audio);
    while (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
  }

  async function handle(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
    const method = event.requestContext?.http?.method ?? event.routeKey?.split(" ")[0] ?? "";
    const path = (event.rawPath ?? "").replace(/\/+$/, "");
    const m = ROUTE.exec(path);
    if (method !== "GET" || !m) return refuse(404, "not_found");
    const incidentId = safeDecode(m[1] as string);
    const tier = parseTier(m[2] as string);
    if (tier === undefined) return refuse(404, "not_found");

    // Fixed reason codes only: raw error messages may carry ARNs or numbers.
    let reason: "table_read" | "incomplete" | "voice_config" | "polly" | "empty_audio" = "table_read";
    try {
      const incident = await deps.store.getIncident(incidentId);
      if (incident === undefined) return refuse(404, "not_found");
      if (incident["status"] !== "open") return refuse(409, "no_current_call");

      const call = currentCall(await deps.store.listTimeline(incidentId), tier);
      if (call === undefined) return refuse(409, "no_current_call");

      const key = `${incidentId}#${tier}`;
      let audio = cache.get(key);
      if (audio === undefined) {
        const summary = incident["summary"];
        const name = call["name"];
        const at = typeof call["at"] === "string" ? Date.parse(call["at"]) : NaN;
        const from = typeof incident["occurredAt"] === "string" ? Date.parse(incident["occurredAt"]) : NaN;
        if (typeof summary !== "string" || typeof name !== "string" || Number.isNaN(at) || Number.isNaN(from)) {
          reason = "incomplete";
          throw new Error("incident or event incomplete");
        }
        reason = "voice_config";
        const voice = parseVoiceConfig(await deps.voiceConfig());
        if (!voice.ok) throw new Error("voice unavailable");
        const ssml = buildScript({
          level: levelOf(incident["level"]),
          summary,
          // Fixed by the event time, so a replay or a second tab hears the same words (design "Cache").
          elapsedSeconds: Math.max(0, (at - from) / 1000),
          tier,
          onCallName: name,
        });
        reason = "polly";
        const bytes = await deps.synth.synthesize(ssml, voice.voice);
        reason = "empty_audio";
        if (bytes.length === 0) throw new Error("empty audio");
        audio = Buffer.from(bytes).toString("base64");
        remember(key, audio);
      }
      return { statusCode: 200, headers: { "Content-Type": "audio/mpeg" }, body: audio, isBase64Encoded: true };
    } catch (err) {
      log("operator_audio_unavailable", {
        incidentId,
        tier,
        reason,
        error: err instanceof Error ? err.name : "unknown",
      });
      return refuse(502, "unavailable");
    }
  }

  return { handle };
}

// ---------- wiring ----------

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

function wire(): ReturnType<typeof createAudioHandler> {
  const table = requireEnv("TABLE_NAME");
  const voiceParam = requireEnv("VOICE_PARAM");
  const doc = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  const ssm = new SSMClient({});
  const polly = new PollyClient({});
  return createAudioHandler({
    store: {
      async getIncident(incidentId) {
        const out = await doc.send(new GetCommand({ TableName: table, Key: { pk: incidentId, sk: "INCIDENT" } }));
        return out.Item;
      },
      async listTimeline(incidentId) {
        const items: Item[] = [];
        let startKey: Record<string, unknown> | undefined;
        do {
          const out = await doc.send(
            new QueryCommand({
              TableName: table,
              KeyConditionExpression: "pk = :pk AND begins_with(sk, :prefix)",
              ExpressionAttributeValues: { ":pk": incidentId, ":prefix": TIMELINE_PREFIX },
              ScanIndexForward: true,
              ExclusiveStartKey: startKey,
            }),
          );
          items.push(...((out.Items ?? []) as Item[]));
          startKey = out.LastEvaluatedKey;
        } while (startKey !== undefined);
        return items;
      },
    },
    synth: {
      async synthesize(ssml, voice) {
        const out = await polly.send(
          new SynthesizeSpeechCommand({
            Text: ssml,
            TextType: "ssml",
            OutputFormat: "mp3",
            VoiceId: voice.voiceId as never,
            Engine: voice.engine as never,
          }),
        );
        return (await out.AudioStream?.transformToByteArray()) ?? new Uint8Array();
      },
    },
    voiceConfig: async () => {
      const out = await ssm.send(new GetParameterCommand({ Name: voiceParam, WithDecryption: true }));
      return out.Parameter?.Value;
    },
    log: (msg, fields) => console.log(JSON.stringify({ msg, ...fields })),
  });
}

let cached: ReturnType<typeof createAudioHandler> | undefined;

export async function handler(event: APIGatewayProxyEventV2): Promise<APIGatewayProxyResultV2> {
  try {
    cached ??= wire();
  } catch (err) {
    console.log(JSON.stringify({ msg: "operator_audio_config_error", error: err instanceof Error ? err.message : "unknown" }));
    return refuse(502, "unavailable");
  }
  return cached.handle(event);
}
