import { describe, expect, it } from "vitest";
import { createSigV4Signer, regionFromUrl, type CredentialsProvider } from "../../cloudwatch-adapter/signer.js";

// Fixed fake credentials: never real, never read from the environment.
const FAKE_KEY = "AKIDEXAMPLEFAKE000000";
const FAKE_SECRET = "fakeSecretAccessKeyForTestsOnly0000000000";
const credentials: CredentialsProvider = async () => ({
  accessKeyId: FAKE_KEY,
  secretAccessKey: FAKE_SECRET,
});

const BODY = '{"hello":"world"}';

function scopeOf(authorization: string): string {
  const match = /Credential=([^,]+)/.exec(authorization);
  return match?.[1] ?? "";
}

describe("regionFromUrl", () => {
  it("reads the region from an execute-api host", () => {
    expect(regionFromUrl(new URL("https://abc123.execute-api.eu-west-2.amazonaws.com/v0/x"))).toBe(
      "eu-west-2",
    );
  });

  it("returns undefined for other hosts", () => {
    expect(regionFromUrl(new URL("https://example.com/v0/x"))).toBeUndefined();
  });
});

describe("createSigV4Signer", () => {
  it("names execute-api and the URL region in the credential scope", async () => {
    const sign = createSigV4Signer({ credentials, awsRegion: "us-east-1" });
    const headers = await sign({
      url: new URL("https://abc123.execute-api.eu-west-2.amazonaws.com/v0/incident-events"),
      body: BODY,
    });
    const auth = headers["authorization"] ?? "";
    expect(auth).toMatch(/^AWS4-HMAC-SHA256 /);
    const scope = scopeOf(auth);
    expect(scope).toMatch(new RegExp(`^${FAKE_KEY}/\\d{8}/eu-west-2/execute-api/aws4_request$`));
    expect(headers["x-amz-date"]).toBeDefined();
    expect(headers["content-type"]).toBe("application/json");
  });

  it("falls back to AWS_REGION when the host has no region", async () => {
    const sign = createSigV4Signer({ credentials, awsRegion: "us-east-1" });
    const headers = await sign({
      url: new URL("https://ingest.example.com/v0/incident-events"),
      body: BODY,
    });
    expect(scopeOf(headers["authorization"] ?? "")).toMatch(/\/us-east-1\/execute-api\/aws4_request$/);
  });

  it("returns no host header in any casing, but signs it", async () => {
    const sign = createSigV4Signer({ credentials, awsRegion: "us-east-1" });
    const headers = await sign({
      url: new URL("https://abc123.execute-api.us-east-1.amazonaws.com/v0/incident-events"),
      body: BODY,
    });
    expect(Object.keys(headers).map((k) => k.toLowerCase())).not.toContain("host");
    expect(headers["authorization"]).toMatch(/SignedHeaders=[^,]*\bhost\b/);
  });

  it("includes the session token header when credentials have one", async () => {
    const sign = createSigV4Signer({
      credentials: async () => ({
        accessKeyId: FAKE_KEY,
        secretAccessKey: FAKE_SECRET,
        sessionToken: "fake-session-token",
      }),
      awsRegion: "us-east-1",
    });
    const headers = await sign({
      url: new URL("https://abc123.execute-api.us-east-1.amazonaws.com/v0/incident-events"),
      body: BODY,
    });
    expect(headers["x-amz-security-token"]).toBe("fake-session-token");
  });

  it("throws a constant message without a region and never calls credentials", async () => {
    let called = false;
    const sign = createSigV4Signer({
      credentials: async () => {
        called = true;
        return { accessKeyId: FAKE_KEY, secretAccessKey: FAKE_SECRET };
      },
      awsRegion: undefined,
    });
    await expect(
      sign({ url: new URL("https://ingest.example.com/v0/incident-events"), body: BODY }),
    ).rejects.toThrow("signing region unavailable");
    expect(called).toBe(false);
  });

  it("treats an empty AWS_REGION as missing", async () => {
    const sign = createSigV4Signer({ credentials, awsRegion: "" });
    await expect(
      sign({ url: new URL("https://ingest.example.com/x"), body: BODY }),
    ).rejects.toThrow();
  });

  it("does not leak credentials in a thrown error", async () => {
    const sign = createSigV4Signer({
      credentials: async () => {
        throw new Error("no creds");
      },
      awsRegion: "us-east-1",
    });
    const err = await sign({
      url: new URL("https://abc123.execute-api.us-east-1.amazonaws.com/x"),
      body: BODY,
    }).catch((e: unknown) => e);
    expect(String(err)).not.toContain(FAKE_SECRET);
  });
});
