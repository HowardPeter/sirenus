// Feature: escalation-adapter, Property 19: Signing Region resolution
// **Validates: Requirements 11.3, 11.7**
import fc from "fast-check";
import { describe, it, expect } from "vitest";
import { createSigV4Signer, regionFromUrl, type CredentialsProvider } from "../../../cloudwatch-adapter/signer.js";

const RUNS = 100;
const BODY = '{"hello":"world"}';

// Fixed fake credentials: never real, never read from the environment.
const credentials: CredentialsProvider = async () => ({
  accessKeyId: "AKIDEXAMPLEFAKE000000",
  secretAccessKey: "fakeSecretAccessKeyForTestsOnly0000000000",
});

const ALNUM = "abcdefghijklmnopqrstuvwxyz0123456789".split("");
const LOWER = "abcdefghijklmnopqrstuvwxyz".split("");

const apiIdArb = fc.array(fc.constantFrom(...ALNUM), { minLength: 1, maxLength: 12 }).map((c) => c.join(""));
const regionArb = fc
  .tuple(
    fc.array(fc.constantFrom(...LOWER), { minLength: 2, maxLength: 3 }).map((c) => c.join("")),
    fc.array(fc.constantFrom(...LOWER), { minLength: 3, maxLength: 9 }).map((c) => c.join("")),
    fc.integer({ min: 1, max: 9 }),
  )
  .map(([a, b, n]) => `${a}-${b}-${n}`);

/** Hosts that are not `{apiId}.execute-api.{region}.amazonaws.com`. */
const otherHostArb = fc.oneof(
  fc
    .tuple(apiIdArb, fc.constantFrom("example.com", "example.org", "amazonaws.com", "execute-api.example.com"))
    .map(([id, d]) => `${id}.${d}`),
  apiIdArb.map((id) => `${id}.lambda-url.us-east-1.on.aws`),
  apiIdArb.map((id) => `${id}.execute-api.us-east-1.amazonaws.com.evil.example`),
  regionArb.map((r) => `execute-api.${r}.amazonaws.com`),
  fc.constant("localhost"),
);

function scopeRegion(authorization: string): string | undefined {
  const scope = /Credential=([^,]+)/.exec(authorization)?.[1];
  // key/date/region/service/aws4_request
  return scope?.split("/")[2];
}

describe("Property 19: Signing Region resolution", () => {
  it("regionFromUrl returns the region of an execute-api host", () => {
    fc.assert(
      fc.property(apiIdArb, regionArb, (apiId, region) => {
        const url = new URL(`https://${apiId}.execute-api.${region}.amazonaws.com/v0/incident-events`);
        expect(regionFromUrl(url)).toBe(region);
      }),
      { numRuns: RUNS },
    );
  });

  it("signs with the URL region even when AWS_REGION differs or is missing", async () => {
    await fc.assert(
      fc.asyncProperty(
        apiIdArb,
        regionArb,
        fc.option(regionArb, { nil: undefined }),
        async (apiId, region, fallback) => {
          const sign = createSigV4Signer({ credentials, awsRegion: fallback });
          const headers = await sign({
            url: new URL(`https://${apiId}.execute-api.${region}.amazonaws.com/v0/incident-events`),
            body: BODY,
          });
          expect(scopeRegion(headers["authorization"] ?? "")).toBe(region);
        },
      ),
      { numRuns: RUNS },
    );
  });

  it("non-matching hosts give undefined and the signer uses AWS_REGION", async () => {
    await fc.assert(
      fc.asyncProperty(otherHostArb, regionArb, async (host, fallback) => {
        const url = new URL(`https://${host}/v0/incident-events`);
        expect(regionFromUrl(url)).toBeUndefined();
        const sign = createSigV4Signer({ credentials, awsRegion: fallback });
        const headers = await sign({ url, body: BODY });
        expect(scopeRegion(headers["authorization"] ?? "")).toBe(fallback);
      }),
      { numRuns: RUNS },
    );
  });

  it("throws when the host gives no region and AWS_REGION is unavailable", async () => {
    await fc.assert(
      fc.asyncProperty(otherHostArb, fc.constantFrom(undefined, ""), async (host, fallback) => {
        const sign = createSigV4Signer({ credentials, awsRegion: fallback });
        await expect(
          sign({ url: new URL(`https://${host}/v0/incident-events`), body: BODY }),
        ).rejects.toThrow("signing region unavailable");
      }),
      { numRuns: RUNS },
    );
  });
});
