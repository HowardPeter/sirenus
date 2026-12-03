import { Sha256 } from "@aws-crypto/sha256-js";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { HttpRequest } from "@smithy/protocol-http";
import { SignatureV4 } from "@smithy/signature-v4";

/** The full URL and the exact serialized body that will be sent. */
export interface UnsignedRequest {
  readonly url: URL;
  readonly body: string;
}

/** Returns the headers to send, including `authorization`. Never includes `host`. */
export type Signer = (req: UnsignedRequest) => Promise<Readonly<Record<string, string>>>;

type CredentialsProvider = ReturnType<typeof defaultProvider>;

const EXECUTE_API_HOST = /^[a-z0-9]+\.execute-api\.([a-z0-9-]+)\.amazonaws\.com(\.cn)?$/;

export function regionFromUrl(url: URL): string | undefined {
  return EXECUTE_API_HOST.exec(url.hostname.toLowerCase())?.[1];
}

/** SigV4 for API Gateway (`execute-api`). Region comes from the host, else `fallbackRegion`. */
export function createSigV4Signer(
  fallbackRegion: string | undefined,
  credentials: CredentialsProvider = defaultProvider(),
): Signer {
  return async ({ url, body }) => {
    const region = regionFromUrl(url) ?? fallbackRegion;
    if (!region) throw new Error("signing region unavailable");
    const signer = new SignatureV4({ service: "execute-api", region, credentials, sha256: Sha256 });
    const query: Record<string, string> = {};
    for (const [key, value] of url.searchParams) query[key] = value;
    const request = new HttpRequest({
      method: "POST",
      protocol: url.protocol,
      hostname: url.hostname,
      port: url.port ? Number(url.port) : undefined,
      path: url.pathname,
      query,
      headers: { host: url.host, "content-type": "application/json" },
      body,
    });
    const signed = await signer.sign(request);
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(signed.headers)) {
      if (name.toLowerCase() !== "host") headers[name] = value;
    }
    return headers;
  };
}
