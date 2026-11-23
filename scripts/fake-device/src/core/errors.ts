// Secret-safe stderr line construction. Pure: no I/O, no clock.
// Design: "Error Handling" (secret-safe lines). Requirements 3.7, 10.1, 10.2, 10.5.
//
// A line is fixed text plus an allow list of parts: the error's code or name, the parameter path,
// the file path, and the flag or value the user typed. The raw `message` of an SDK, TLS or MQTT
// error is never read, so a certificate, key, credential or parameter value cannot reach a line.

export const LINE_PREFIX = "fake-device: ";

/** Anything with a kind and a message built from fixed text plus allow-listed parts (ArgsError, OutputsError). */
export interface NamedSetupError {
  readonly kind: string;
  readonly message: string;
}

// A code or name is kept only when it looks like an identifier (for example `AccessDeniedException`,
// `ECONNREFUSED`, `ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE`). Anything else, such as PEM text, is dropped.
const IDENTIFIER_PATTERN = /^[A-Za-z][A-Za-z0-9_.]{0,59}$/;
const UNKNOWN_CODE = "UnknownError";

/** Collapse control characters so a part can never break the one-line rule. */
function oneLine(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, " ").trim();
}

function line(text: string): string {
  return `${LINE_PREFIX}${oneLine(text)}`;
}

/**
 * Pick the allow-listed identifier of a thrown value: its `code`, else its `name`, else "UnknownError".
 * The `message`, `stack` and every other property are never read.
 */
export function errorCode(err: unknown): string {
  if (typeof err !== "object" || err === null) return UNKNOWN_CODE;
  const rec = err as { code?: unknown; name?: unknown };
  for (const candidate of [rec.code, rec.name]) {
    if (typeof candidate === "string" && IDENTIFIER_PATTERN.test(candidate)) return candidate;
  }
  return UNKNOWN_CODE;
}

/** Setup_Error from argument or outputs parsing (10.1). The message holds fixed text and allow-listed parts only. */
export function setupErrorLine(error: NamedSetupError): string {
  return line(error.message);
}

/** Parameter store read failed (10.2): names the parameter path and the error code, no part of the value. */
export function ssmErrorLine(parameterPath: string, err: unknown): string {
  return line(`cannot read parameter ${parameterPath}: ${errorCode(err)}`);
}

/** The certificate or key read from the parameter store is empty or unusable (10.1, 10.2). */
export function credentialUnusableLine(parameterPath: string): string {
  return line(`parameter ${parameterPath} does not hold a usable value`);
}

/** A connect attempt failed, for example bad certificate, denied policy or TLS error (4.5). */
export function connectErrorLine(err: unknown): string {
  return line(`connect failed: ${errorCode(err)}`);
}

/** The broker rejected the subscription (4.6). */
export function subscriptionRejectedLine(topic: string): string {
  return line(`subscription to ${topic} was rejected by the broker`);
}

/** Timeout elapsed before Ready in `probe` or `retained` mode (10.3). */
export function neverReadyLine(timeoutSeconds: number): string {
  return line(`never became ready within the timeout of ${timeoutSeconds} s`);
}

/** Ready, but no message within the Timeout in `retained` mode (9.7). */
export function noRetainedMessageLine(timeoutSeconds: number): string {
  return line(`no retained message was received within the timeout of ${timeoutSeconds} s`);
}
