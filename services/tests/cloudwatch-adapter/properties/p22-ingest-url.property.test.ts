// Feature: escalation-adapter, Property 22: INGEST_URL must be set
// **Validates: Requirements 21.3**
import fc from "fast-check";
import { describe, it, expect } from "vitest";
import { readIngestUrl } from "../../../cloudwatch-adapter/config.js";

const RUNS = 200;
// Marker that never appears in an error message, so an echoed value is detectable.
const MARKER = "zq9marker";

const labelArb = fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/);
const hostArb = fc
  .array(labelArb, { minLength: 1, maxLength: 3 })
  .map((parts) => `${MARKER}${parts.join(".")}.example`);
const pathArb = fc
  .array(fc.stringMatching(/^[a-z0-9-]{1,8}$/), { maxLength: 3 })
  .map((segs) => (segs.length ? `/${segs.join("/")}` : ""));
const padArb = fc.stringMatching(/^[ \t\n]{0,3}$/);

const httpsUrlArb = fc.tuple(hostArb, pathArb).map(([h, p]) => `https://${h}${p}`);
const nonHttpsUrlArb = fc
  .tuple(fc.constantFrom("http", "ftp", "ws", "wss", "file", "ssh"), hostArb, pathArb)
  .map(([s, h, p]) => `${s}://${h}${p}`);
// No scheme separator, so URL parsing must reject it.
const unparseableArb = fc.stringMatching(/^[a-z0-9 /_-]{1,20}$/).map((s) => `${MARKER}${s}`.trim());
const blankArb = fc.stringMatching(/^[ \t\r\n]{0,8}$/);

function errorOf(env: Record<string, string | undefined>): Error {
  try {
    readIngestUrl(env);
  } catch (e) {
    expect(e).toBeInstanceOf(Error);
    return e as Error;
  }
  throw new Error("expected readIngestUrl to throw");
}

describe("Property 22: INGEST_URL must be set", () => {
  it("throws naming INGEST_URL when it is missing", () => {
    fc.assert(
      fc.property(fc.dictionary(fc.constantFrom("OTHER", "REGION", "STAGE"), fc.string()), (env) => {
        expect(errorOf(env).message).toContain("INGEST_URL");
      }),
      { numRuns: RUNS, seed: 22 },
    );
    expect(errorOf({ INGEST_URL: undefined }).message).toContain("INGEST_URL");
  });

  it("throws naming INGEST_URL when it is blank", () => {
    fc.assert(
      fc.property(blankArb, (v) => {
        expect(errorOf({ INGEST_URL: v }).message).toContain("INGEST_URL");
      }),
      { numRuns: RUNS, seed: 22 },
    );
  });

  it("throws without echoing the value when it is unparseable", () => {
    fc.assert(
      fc.property(unparseableArb, (v) => {
        const msg = errorOf({ INGEST_URL: v }).message;
        expect(msg).toContain("INGEST_URL");
        expect(msg).not.toContain(MARKER);
      }),
      { numRuns: RUNS, seed: 22 },
    );
  });

  it("throws without echoing the value when it is not https", () => {
    fc.assert(
      fc.property(nonHttpsUrlArb, (v) => {
        const msg = errorOf({ INGEST_URL: v }).message;
        expect(msg).toContain("INGEST_URL");
        expect(msg).not.toContain(MARKER);
      }),
      { numRuns: RUNS, seed: 22 },
    );
  });

  it("returns valid https URLs (trimmed)", () => {
    fc.assert(
      fc.property(padArb, httpsUrlArb, padArb, (pre, url, post) => {
        expect(readIngestUrl({ INGEST_URL: `${pre}${url}${post}` })).toBe(url);
      }),
      { numRuns: RUNS, seed: 22 },
    );
  });
});
