export type LogFields = Readonly<Record<string, unknown>>;

type Severity = "log" | "warn" | "error";

/**
 * Writes one single-line JSON object with `msg` as the first key.
 * Severity is carried only by the console method; no severity key is added.
 * The console method is looked up at call time so tests can spy on it.
 */
function write(severity: Severity, msg: string, fields?: LogFields): void {
  let line: string;
  try {
    const entry: Record<string, unknown> = { msg };
    if (fields !== undefined) {
      for (const [key, value] of Object.entries(fields)) {
        if (key !== "msg") {
          entry[key] = value;
        }
      }
    }
    line = JSON.stringify(entry);
  } catch {
    // Circular values, BigInt, throwing getters or toJSON: a log call must never fail a handler.
    line = JSON.stringify({ msg, logError: "unserializable" });
  }
  console[severity](line);
}

/** console.log(JSON.stringify({ msg, ...fields })). One line, severity info. */
export function logInfo(msg: string, fields?: LogFields): void {
  write("log", msg, fields);
}

/** console.warn(...). */
export function logWarn(msg: string, fields?: LogFields): void {
  write("warn", msg, fields);
}

/** console.error(...). */
export function logError(msg: string, fields?: LogFields): void {
  write("error", msg, fields);
}
