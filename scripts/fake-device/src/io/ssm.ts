// Certificate and key reads from the parameter store (3.6, 3.7, 10.2, 10.5).
// The values go straight into the returned object and nowhere else. A failure carries the parameter
// path and the error code only, never the SDK message and never any part of a value.
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { credentialUnusableLine, LINE_PREFIX, ssmErrorLine } from "../core/errors.ts";

export interface DeviceCredentials {
  readonly cert: string;
  readonly key: string;
}

/** The one SSM call this module makes; lets tests pass a fake client. */
export interface SsmLike {
  send(command: GetParameterCommand): Promise<{ Parameter?: { Value?: string } }>;
}

/** Setup_Error from a parameter read. `line` is the ready-to-write stderr line (10.1, 10.2). */
export class SsmReadError extends Error {
  readonly kind = "ssm-read-failed";
  readonly line: string;
  constructor(line: string) {
    super(line.startsWith(LINE_PREFIX) ? line.slice(LINE_PREFIX.length) : line);
    this.name = "SsmReadError";
    this.line = line;
  }
}

export function certParameterPath(prefix: string, name: string): string {
  return `${prefix.replace(/\/+$/, "")}/${name}/cert`;
}

export function keyParameterPath(prefix: string, name: string): string {
  return `${prefix.replace(/\/+$/, "")}/${name}/key`;
}

async function readParameter(client: SsmLike, path: string, decrypt: boolean): Promise<string> {
  let value: string | undefined;
  try {
    const res = await client.send(new GetParameterCommand({ Name: path, WithDecryption: decrypt }));
    value = res.Parameter?.Value;
  } catch (err) {
    // Only the code or name of the error is read (errorCode); its message is never touched.
    throw new SsmReadError(ssmErrorLine(path, err));
  }
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new SsmReadError(credentialUnusableLine(path));
  }
  return value;
}

/**
 * Read the device certificate (String) and private key (SecureString, decrypted) in parallel
 * with the caller's default credential chain and the outputs region (3.6).
 * Throws SsmReadError naming the parameter path when either read fails (10.2).
 */
export async function readDeviceCredentials(
  region: string,
  prefix: string,
  name: string,
  client: SsmLike = new SSMClient({ region }),
): Promise<DeviceCredentials> {
  const certPath = certParameterPath(prefix, name);
  const keyPath = keyParameterPath(prefix, name);
  const results = await Promise.allSettled([
    readParameter(client, certPath, false),
    readParameter(client, keyPath, true),
  ]);
  const [cert, key] = results;
  // Report the first failure in a fixed order (cert, then key) so the line is deterministic.
  if (cert.status === "rejected") throw cert.reason;
  if (key.status === "rejected") throw key.reason;
  return { cert: cert.value, key: key.value };
}
