/** Voice_Config: the Operator's Polly voice and engine, one JSON object in one SSM parameter. */
export interface VoiceConfig {
  voiceId: string;
  engine: string;
}

export type VoiceConfigResult =
  | { ok: true; voice: VoiceConfig }
  | { ok: false; errorCode: "ParameterNotFound" };

const REJECTED: VoiceConfigResult = { ok: false, errorCode: "ParameterNotFound" };

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/**
 * Parses the Voice_Config value. Pure; never throws and never echoes the value.
 * Non-JSON, non-object, a missing key, or an empty or non-string key is rejected
 * as `ParameterNotFound` (a failed start); extra keys are ignored. No default voice.
 */
export function parseVoiceConfig(raw: unknown): VoiceConfigResult {
  if (typeof raw !== "string") return REJECTED;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return REJECTED;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return REJECTED;
  const { voiceId, engine } = parsed as Record<string, unknown>;
  if (!nonEmptyString(voiceId) || !nonEmptyString(engine)) return REJECTED;
  return { ok: true, voice: { voiceId, engine } };
}
