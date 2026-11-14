import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

describe("cloudwatch-adapter entry", () => {
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("fails the import with an error naming INGEST_URL when it is unset", async () => {
    vi.stubEnv("INGEST_URL", "");
    await expect(import("../../cloudwatch-adapter/index")).rejects.toThrow(/INGEST_URL/);
  });

  it("fails the import when INGEST_URL is not https", async () => {
    vi.stubEnv("INGEST_URL", "http://abc.execute-api.us-east-1.amazonaws.com/ingest");
    const err = await import("../../cloudwatch-adapter/index").then(
      () => undefined,
      (e: unknown) => e as Error,
    );
    expect(err?.message).toContain("INGEST_URL");
    expect(err?.message).not.toContain("amazonaws");
  });

  it("exports a handler without network or credential resolution when INGEST_URL is valid", async () => {
    vi.stubEnv("INGEST_URL", "https://abc123.execute-api.us-east-1.amazonaws.com/ingest");
    vi.stubEnv("AWS_REGION", "us-east-1");
    const mod = await import("../../cloudwatch-adapter/index");
    expect(typeof mod.handler).toBe("function");
  });
});
