// Configuration read for the real call. Spec: voice-operator design "Reading configuration" (2.1, 2.8, 3.3).
// One SSM GetParameters call with decryption. Values are never logged or put in an error.
import { GetParametersCommand, type SSMClient } from "@aws-sdk/client-ssm";
import { startBudget, type Budget, type Clock } from "../shared/call-budget";
import { parseVoiceConfig, type VoiceConfig } from "../shared/operator-voice";

/** Fixed suffixes appended to `SSM_PREFIX`. Names are in docs/briefs/m4-voice-operator-infra.md. */
export const INSTANCE_ID_SUFFIX = "/connect/instance-id";
export const FLOW_ID_SUFFIX = "/connect/operator-flow-id";
export const SOURCE_NUMBER_SUFFIX = "/connect/source-number";
export const VOICE_SUFFIX = "/operator/voice";

export const PARAMETER_NOT_FOUND = "ParameterNotFound";
export const UNKNOWN_ERROR = "UnknownError";

interface GetParametersAnswer {
  Parameters?: readonly { Name?: string; Value?: string }[];
  InvalidParameters?: readonly string[];
}

/** The one SSM call this step makes. */
export interface SsmReader {
  getParameters(input: {
    Names: readonly string[];
    WithDecryption: boolean;
  }): Promise<GetParametersAnswer>;
}

export function createSsmReader(client: SSMClient): SsmReader {
  return {
    async getParameters({ Names, WithDecryption }) {
      return client.send(new GetParametersCommand({ Names: [...Names], WithDecryption }));
    },
  };
}

/** Values the real call needs. Sensitive: pass only to Connect, never log or store. */
export interface CallConfig {
  readonly destinationNumber: string;
  readonly instanceId: string;
  readonly flowId: string;
  readonly sourceNumber: string;
  readonly voice: VoiceConfig;
}

/** A failed read. `errorCode` is an SDK error name, `ParameterNotFound` or `DeadlineExceeded`; never a message. */
export type CallConfigResult =
  | { readonly ok: true; readonly config: CallConfig }
  | { readonly ok: false; readonly errorCode: string };

export interface ReadCallConfigDeps {
  readonly ssm: SsmReader;
  /** Shared budget of the step, started at step start. Defaults to a new 5 s budget. */
  readonly budget?: Budget;
  readonly clock?: Clock;
}

export interface ReadCallConfigInput {
  /** `SSM_PREFIX`, e.g. the `/sirenus/<env>` part. */
  readonly prefix: string | undefined;
  /** Name of the roster number parameter, from the roster entry. */
  readonly phoneParameterName: string;
}

const notFound: CallConfigResult = { ok: false, errorCode: PARAMETER_NOT_FOUND };

export function errorCodeOf(err: unknown): string {
  const name = (err as { name?: unknown } | null | undefined)?.name;
  return typeof name === "string" && name !== "" && name !== "Error" ? name : UNKNOWN_ERROR;
}

/**
 * Reads the five values in one batch call with decryption. Never throws.
 * A missing prefix or name, a non-empty invalid list, a missing or empty value and a malformed
 * Voice_Config all give `ParameterNotFound` (3.3), so Connect is never called with a missing value.
 * Transient SSM errors retry under the shared budget; any other error is final.
 */
export async function readCallConfig(
  deps: ReadCallConfigDeps,
  input: ReadCallConfigInput,
): Promise<CallConfigResult> {
  const prefix = typeof input.prefix === "string" ? input.prefix.replace(/\/+$/, "") : "";
  if (prefix === "" || input.phoneParameterName === "") return notFound;

  const names = {
    phone: input.phoneParameterName,
    instanceId: `${prefix}${INSTANCE_ID_SUFFIX}`,
    flowId: `${prefix}${FLOW_ID_SUFFIX}`,
    sourceNumber: `${prefix}${SOURCE_NUMBER_SUFFIX}`,
    voice: `${prefix}${VOICE_SUFFIX}`,
  };
  const budget = deps.budget ?? startBudget(deps.clock);

  let answer: GetParametersAnswer;
  try {
    answer = await budget.run(() =>
      deps.ssm.getParameters({ Names: Object.values(names), WithDecryption: true }),
    );
  } catch (err) {
    return { ok: false, errorCode: errorCodeOf(err) };
  }

  if ((answer.InvalidParameters?.length ?? 0) > 0) return notFound;

  const byName = new Map<string, string>();
  for (const p of answer.Parameters ?? []) {
    if (typeof p.Name === "string" && typeof p.Value === "string") byName.set(p.Name, p.Value);
  }
  const get = (name: string): string | undefined => {
    const value = byName.get(name);
    return value === undefined || value === "" ? undefined : value;
  };

  const destinationNumber = get(names.phone);
  const instanceId = get(names.instanceId);
  const flowId = get(names.flowId);
  const sourceNumber = get(names.sourceNumber);
  const voiceRaw = get(names.voice);
  if (
    destinationNumber === undefined ||
    instanceId === undefined ||
    flowId === undefined ||
    sourceNumber === undefined ||
    voiceRaw === undefined
  ) {
    return notFound;
  }

  const voice = parseVoiceConfig(voiceRaw);
  if (!voice.ok) return { ok: false, errorCode: voice.errorCode };

  return {
    ok: true,
    config: { destinationNumber, instanceId, flowId, sourceNumber, voice: voice.voice },
  };
}
