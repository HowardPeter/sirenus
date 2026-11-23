// Feature: fake-device, Property 12: no line contains raw third-party text (SDK, TLS or MQTT error messages, certificate-like or key-like blocks)
// **Validates: Requirements 10.2, 10.5**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  LINE_PREFIX,
  connectErrorLine,
  credentialUnusableLine,
  errorCode,
  neverReadyLine,
  noRetainedMessageLine,
  ssmErrorLine,
  subscriptionRejectedLine,
} from "../../src/core/errors.ts";

const RUNS = 150;
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=".split("");

const pemArb = fc
  .tuple(
    fc.constantFrom("CERTIFICATE", "RSA PRIVATE KEY", "PRIVATE KEY", "EC PRIVATE KEY"),
    fc.array(fc.string({ unit: fc.constantFrom(...B64), minLength: 4, maxLength: 64 }), { minLength: 1, maxLength: 5 }),
  )
  .map(([label, rows]) => `-----BEGIN ${label}-----\n${rows.join("\n")}\n-----END ${label}-----`);

/** Free text with a marker so it cannot collide with the fixed wording of a line. The space and colon keep it from being an identifier. */
const freeTextArb = fc.string({ minLength: 1, maxLength: 80 }).map((s) => `leak: ${s}`);

/** Third-party text: an SDK/TLS/MQTT message, or a certificate/key block, possibly embedded in a message. */
const rawArb = fc.oneof(
  pemArb,
  freeTextArb,
  fc.tuple(freeTextArb, pemArb).map(([a, b]) => `${a} ${b}`),
);

const identifierArb = fc.constantFrom("AccessDeniedException", "ECONNREFUSED", "ERR_SSL_PEER_DID_NOT_RETURN_A_CERTIFICATE", "ParameterNotFound", "Error");
const pathArb = fc
  .array(fc.string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789-_".split("")), minLength: 1, maxLength: 10 }), { minLength: 1, maxLength: 4 })
  .map((parts) => `/${parts.join("/")}`);

/** A thrown value that carries third-party text in every property that could leak, plus an optional safe code. */
const thrownArb = fc
  .tuple(rawArb, rawArb, rawArb, fc.option(identifierArb, { nil: undefined }))
  .map(([message, stack, other, code]) => {
    const err = new Error(message) as Error & Record<string, unknown>;
    err.stack = stack;
    err.detail = other;
    err.$response = { body: other };
    if (code !== undefined) err.code = code;
    return { err, raws: [message, stack, other] };
  });

/** A thrown value whose code and name are raw text, not identifiers. */
const hostileCodeArb = fc.tuple(rawArb, rawArb).map(([code, name]) => ({
  err: { code, name, message: code },
  raws: [code, name],
}));

function expectSafeLine(text: string, raws: string[]): void {
  expect(text.startsWith(LINE_PREFIX)).toBe(true);
  expect(/[\r\n]/.test(text)).toBe(false);
  for (const raw of raws) {
    expect(text.includes(raw)).toBe(false);
    for (const row of raw.split("\n")) {
      if (row.length >= 4) expect(text.includes(row)).toBe(false);
    }
    expect(text).not.toContain("-----BEGIN");
  }
}

describe("Property 12: secret-safe error lines", () => {
  it("Feature: fake-device, Property 12 - SSM error line holds the path and a code, never the raw text", () => {
    fc.assert(
      fc.property(pathArb, fc.oneof(thrownArb, hostileCodeArb), (path, { err, raws }) => {
        const text = ssmErrorLine(path, err);
        expectSafeLine(text, raws);
        expect(text).toContain(path);
      }),
      { numRuns: RUNS },
    );
  });

  it("Feature: fake-device, Property 12 - connect error line never carries the raw text", () => {
    fc.assert(
      fc.property(fc.oneof(thrownArb, hostileCodeArb), ({ err, raws }) => {
        expectSafeLine(connectErrorLine(err), raws);
      }),
      { numRuns: RUNS },
    );
  });

  it("Feature: fake-device, Property 12 - the code is kept when it is an identifier and dropped otherwise", () => {
    fc.assert(
      fc.property(identifierArb, hostileCodeArb, (code, hostile) => {
        expect(errorCode({ code, message: "x" })).toBe(code);
        expect(errorCode(hostile.err)).toBe("UnknownError");
      }),
      { numRuns: RUNS },
    );
  });

  it("Feature: fake-device, Property 12 - non-object throws give UnknownError", () => {
    fc.assert(
      fc.property(fc.oneof(rawArb, fc.constant(null), fc.constant(undefined), fc.integer()), (value) => {
        expect(errorCode(value)).toBe("UnknownError");
        if (typeof value === "string") expectSafeLine(connectErrorLine(value), [value]);
      }),
      { numRuns: RUNS },
    );
  });

  it("Feature: fake-device, Property 12 - fixed-text lines are one line with the prefix", () => {
    fc.assert(
      fc.property(pathArb, fc.integer({ min: 1, max: 3600 }), (path, seconds) => {
        for (const text of [
          credentialUnusableLine(path),
          subscriptionRejectedLine(path),
          neverReadyLine(seconds),
          noRetainedMessageLine(seconds),
        ]) {
          expect(text.startsWith(LINE_PREFIX)).toBe(true);
          expect(/[\r\n]/.test(text)).toBe(false);
        }
      }),
      { numRuns: RUNS },
    );
  });
});
