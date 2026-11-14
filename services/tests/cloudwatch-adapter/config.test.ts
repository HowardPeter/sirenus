import { describe, expect, it } from "vitest";
import { readIngestUrl } from "../../cloudwatch-adapter/config.js";

const GOOD = "https://abc123.execute-api.us-east-1.amazonaws.com/v0/incident-events";

describe("readIngestUrl", () => {
  it("returns a good https value", () => {
    expect(readIngestUrl({ INGEST_URL: GOOD })).toBe(GOOD);
  });

  it("trims surrounding whitespace", () => {
    expect(readIngestUrl({ INGEST_URL: `  ${GOOD}\n` })).toBe(GOOD);
  });

  it.each([
    ["missing", {}],
    ["undefined", { INGEST_URL: undefined }],
    ["empty", { INGEST_URL: "" }],
    ["whitespace", { INGEST_URL: " \t\n " }],
    ["http scheme", { INGEST_URL: "http://example.com/v0/incident-events" }],
    ["not a URL", { INGEST_URL: "not a url" }],
    ["no scheme", { INGEST_URL: "example.com/v0/incident-events" }],
    ["other scheme", { INGEST_URL: "ftp://example.com/x" }],
  ] as const)("throws naming INGEST_URL when %s", (_label, env) => {
    expect(() => readIngestUrl(env)).toThrow(/INGEST_URL/);
  });

  it("never includes the rejected value in the message", () => {
    const bad = "http://secret-host.example.com/token-abc";
    try {
      readIngestUrl({ INGEST_URL: bad });
      expect.unreachable();
    } catch (e) {
      expect(String(e)).not.toContain("secret-host");
    }
  });
});
