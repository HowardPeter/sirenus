// Configuration reader for the engine, see design.md "Configuration".

export type Env = Readonly<Record<string, string | undefined>>;

export const TIER1_WAIT_VARIABLE = "TIER1_WAIT_SECONDS";
export const TIER2_WAIT_VARIABLE = "TIER2_WAIT_SECONDS";

export interface TierWaits {
  readonly tier1Seconds: number;
  readonly tier2Seconds: number;
}

export type TierWaitsResult =
  | { readonly ok: true; readonly waits: TierWaits }
  | { readonly ok: false; readonly variable: string };

/** Throws when a required variable is missing or empty; the message names the variable only. */
function requireVariable(env: Env, name: string): string {
  const value = env[name];
  if (value === undefined || value === "") {
    throw new Error(`missing configuration: ${name}`);
  }
  return value;
}

export function readTableName(env: Env = process.env): string {
  return requireVariable(env, "TABLE_NAME");
}

export function readStateMachineArn(env: Env = process.env): string {
  return requireVariable(env, "STATE_MACHINE_ARN");
}

/** Read at call time, so a core without devices never needs it (beacon-firmware 2.7, 2.8). */
export function readIotDataEndpoint(env: Env = process.env): string {
  return requireVariable(env, "IOT_DATA_ENDPOINT");
}

/** Read at call time; the contract owns the topic value (beacon-firmware 2.7, 2.8). */
export function readSignalTopic(env: Env = process.env): string {
  return requireVariable(env, "SIGNAL_TOPIC");
}

/** Accepts only plain decimal digits that form a positive, safe integer. */
export function parseWaitSeconds(raw: string | undefined): number | undefined {
  if (raw === undefined || !/^[0-9]+$/.test(raw)) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * Reads both Tier_Waits. A missing, non-numeric, zero, negative or fractional
 * value is rejected and the result names the variable, never its value.
 */
export function readTierWaits(env: Env = process.env): TierWaitsResult {
  const tier1Seconds = parseWaitSeconds(env[TIER1_WAIT_VARIABLE]);
  if (tier1Seconds === undefined) return { ok: false, variable: TIER1_WAIT_VARIABLE };
  const tier2Seconds = parseWaitSeconds(env[TIER2_WAIT_VARIABLE]);
  if (tier2Seconds === undefined) return { ok: false, variable: TIER2_WAIT_VARIABLE };
  return { ok: true, waits: { tier1Seconds, tier2Seconds } };
}
