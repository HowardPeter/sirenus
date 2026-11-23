// Outputs-file validation and Thing_Name resolution. Pure: the shell reads the file and passes the parsed JSON.

export interface DeviceOutputs {
  readonly region: string;
  readonly iotEndpoint: string;
  readonly signalTopic: string;
  readonly beaconDevices: readonly string[];
  readonly deviceParamPrefix: string;
}

export type OutputsErrorKind = "outputs-invalid" | "device-not-registered" | "device-ambiguous";

export interface OutputsError {
  readonly kind: OutputsErrorKind;
  readonly message: string;
}

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: OutputsError };

function fail(kind: OutputsErrorKind, message: string): { ok: false; error: OutputsError } {
  return { ok: false, error: { kind, message } };
}

function isNonEmptyString(v: unknown): v is string {
  return typeof v === "string" && v.length > 0;
}

/**
 * Check the parsed Outputs_File for the five required values (3.1, 3.5).
 * Errors name the missing or malformed key and the file path, never a value.
 */
export function parseOutputs(parsed: unknown, filePath: string): Result<DeviceOutputs> {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return fail("outputs-invalid", `outputs file ${filePath} is not a JSON object`);
  }
  const o = parsed as Record<string, unknown>;

  for (const key of ["region", "iot_endpoint", "signal_topic", "device_param_prefix"] as const) {
    if (!isNonEmptyString(o[key])) {
      return fail("outputs-invalid", `outputs file ${filePath} lacks a usable value for ${key}`);
    }
  }
  const devices = o["beacon_devices"];
  if (!Array.isArray(devices) || !devices.every(isNonEmptyString)) {
    return fail("outputs-invalid", `outputs file ${filePath} lacks a usable value for beacon_devices`);
  }

  return {
    ok: true,
    value: {
      region: o["region"] as string,
      iotEndpoint: o["iot_endpoint"] as string,
      signalTopic: o["signal_topic"] as string,
      beaconDevices: [...(devices as string[])],
      deviceParamPrefix: o["device_param_prefix"] as string,
    },
  };
}

/** Pick the single device list entry that ends in `-<name>` (3.2 to 3.4). */
export function resolveThingName(devices: readonly string[], name: string): Result<string> {
  const suffix = `-${name}`;
  const matches = devices.filter((d) => d.endsWith(suffix));
  if (matches.length === 1) {
    return { ok: true, value: matches[0] as string };
  }
  if (matches.length === 0) {
    return fail("device-not-registered", `device not registered: no device ends in ${suffix}`);
  }
  return fail("device-ambiguous", `ambiguous: ${matches.length} devices end in ${suffix}`);
}
