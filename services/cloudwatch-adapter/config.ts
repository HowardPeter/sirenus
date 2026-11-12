const NAME = "INGEST_URL";

/**
 * Returns INGEST_URL as a string.
 * Throws an Error whose message names INGEST_URL and never includes its value.
 * There is no default: a missing, blank, unparseable or non-https value fails.
 */
export function readIngestUrl(env: Readonly<Record<string, string | undefined>>): string {
  const raw = env[NAME];
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new Error(`${NAME} is required and must not be empty`);
  }
  const value = raw.trim();

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${NAME} must be an absolute https URL`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${NAME} must be an absolute https URL`);
  }
  return value;
}
