/** Defensive readers for untrusted input. Pure; they never throw. */

/** Returns the value as a record when it is a non-null, non-array object, otherwise undefined. */
export function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  return value as Readonly<Record<string, unknown>>;
}

/** Returns the string if `value` is a string, otherwise undefined. */
export function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Returns the string only when it is non-empty after trim; the string itself is returned unchanged. */
export function readNonBlank(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}
