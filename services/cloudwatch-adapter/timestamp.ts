const SHAPE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;
const CANONICAL = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Normalizes a CloudWatch or RFC 3339 timestamp to RFC 3339 UTC with a "Z" suffix.
 * Returns undefined when the input is not a string, is empty, does not look like
 * an ISO-8601 date-time with an explicit offset, or cannot be parsed to a valid date.
 */
export function normalizeTimestamp(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length === 0) {
    return undefined;
  }
  // CloudWatch writes offsets as +HHMM; RFC 3339 needs +HH:MM.
  const candidate = raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  // Without the guard, Date would read offset-less strings in the local time zone.
  if (!SHAPE.test(candidate)) {
    return undefined;
  }
  const date = new Date(candidate);
  if (Number.isNaN(date.getTime())) {
    return undefined;
  }
  const iso = date.toISOString();
  // Years outside 0000..9999 give an extended year (+010000), which the schema rejects.
  return CANONICAL.test(iso) ? iso : undefined;
}
