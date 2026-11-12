import net from "node:net";
import { describe, expect, it } from "vitest";
import {
  assertNoAttempts,
  recordedAttempts,
  resetAttempts,
} from "./setup.js";

describe("no-network and no-credentials guard", () => {
  it("scrubs AWS credentials and disables the metadata endpoint", () => {
    expect(process.env["AWS_ACCESS_KEY_ID"]).toBeUndefined();
    expect(process.env["AWS_SECRET_ACCESS_KEY"]).toBeUndefined();
    expect(process.env["AWS_SESSION_TOKEN"]).toBeUndefined();
    expect(process.env["AWS_PROFILE"]).toBeUndefined();
    expect(process.env["AWS_EC2_METADATA_DISABLED"]).toBe("true");
  });

  it("records a fetch attempt even when the caller swallows the error", () => {
    try {
      void fetch("https://example.invalid/hook");
    } catch {
      // swallowed on purpose, as the Sender does
    }
    expect(recordedAttempts()).toEqual([
      "fetch attempted: https://example.invalid/hook",
    ]);
    // Nested expectation: the afterEach check would fail this test.
    expect(() => assertNoAttempts()).toThrow(
      /fetch attempted: https:\/\/example\.invalid\/hook/,
    );
    resetAttempts();
  });

  it("records a socket connect attempt and lists each call", () => {
    try {
      new net.Socket().connect(443, "example.invalid");
    } catch {
      // swallowed on purpose
    }
    try {
      void fetch("https://example.invalid/second");
    } catch {
      // swallowed on purpose
    }
    expect(() => assertNoAttempts()).toThrow(
      /1\. socket connect attempted: example\.invalid:443\n\s+2\. fetch attempted: https:\/\/example\.invalid\/second/,
    );
    resetAttempts();
    expect(recordedAttempts()).toEqual([]);
    expect(() => assertNoAttempts()).not.toThrow();
  });
});
