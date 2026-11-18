import { Sha256 } from "@aws-crypto/sha256-js";
import type { defaultProvider } from "@aws-sdk/credential-provider-node";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";

/** Request handed to the signer: the full URL and the exact serialized body. */
export interface UnsignedRequest {
  readonly url: URL;
  readonly body: string; // serialized JSON, exactly what will be sent
}

/**
 * Returns the headers to send, including `authorization`, `x-amz-date`, `content-type`
 * and `x-amz-security-token` when the credentials have one. Never includes `host`
 * (fetch derives it from the URL; it is still part of the signed headers).
 * Throws when credentials or Region are unavailable.
 */
export type Signer = (req: UnsignedRequest) => Promise<Readonly<Record<string, string>>>;

export type CredentialsProvider = ReturnType<typeof defaultProvider>;

export interface SignerOptions {
  readonly credentials: CredentialsProvider;
  readonly awsRegion: string | undefined;
}

const EXECUTE_API_HOST = /^[a-z0-9]+\.execute-api\.([a-z0-9-]+)\.amazonaws\.com(\.cn)?$/;

/** `{apiId}.execute-api.{region}.amazonaws.com` (also .com.cn) gives the region, otherwise undefined. */
export function regionFromUrl(url: URL): string | undefined {
  const match = EXECUTE_API_HOST.exec(url.hostname.toLowerCase());
  return match?.[1];
}

function queryFromUrl(url: URL): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};
  for (const [key, value] of url.searchParams) {
    const existing = query[key];
    if (existing === undefined) {
      query[key] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      query[key] = [existing, value];
    }
  }
  return query;
}

export function createSigV4Signer(options: SignerOptions): Signer {
  return async ({ url, body }) => {
    const region = regionFromUrl(url) ?? (options.awsRegion ? options.awsRegion : undefined);
    if (!region) {
      // Constant message: nothing from the environment or credentials is included.
      throw new Error("signing region unavailable");
    }

    const signer = new SignatureV4({
      service: "execute-api",
      region,
      credentials: options.credentials,
      sha256: Sha256,
    });

    const request = new HttpRequest({
      method: "POST",
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port ? Number(url.port) : undefined,
      path: url.pathname,
      query: queryFromUrl(url),
      headers: { host: url.host, "content-type": "application/json" },
      body,
    });

    const signed = await signer.sign(request);

    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(signed.headers)) {
      if (name.toLowerCase() === "host") continue;
      headers[name] = value;
    }
    return headers;
  };
}
