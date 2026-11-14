import { describe, expect, it } from "vitest";
import { decodeBody, MAX_BODY_BYTES } from "../../ingest/body";

const b64 = (s: string): string => Buffer.from(s, "utf8").toString("base64");

describe("decodeBody", () => {
  it("parses a plain JSON body", () => {
    expect(decodeBody('{"a":1}', false)).toEqual({ ok: true, value: { a: 1 } });
    expect(decodeBody('{"a":1}', undefined)).toEqual({ ok: true, value: { a: 1 } });
  });

  it("parses a valid base64 body", () => {
    expect(decodeBody(b64('{"a":"é"}'), true)).toEqual({ ok: true, value: { a: "é" } });
  });

  it("reports not_json for a missing or empty body", () => {
    expect(decodeBody(undefined, false)).toEqual({ ok: false, reason: "not_json" });
    expect(decodeBody("", false)).toEqual({ ok: false, reason: "not_json" });
    expect(decodeBody(undefined, true)).toEqual({ ok: false, reason: "not_json" });
  });

  it("reports not_json for text that is not JSON", () => {
    expect(decodeBody("{nope", false)).toEqual({ ok: false, reason: "not_json" });
    expect(decodeBody(b64("hello"), true)).toEqual({ ok: false, reason: "not_json" });
  });

  it("reports not_json for base64 that decodes to invalid UTF-8", () => {
    const bad = Buffer.from([0xff, 0xfe, 0xfd]).toString("base64");
    expect(decodeBody(bad, true)).toEqual({ ok: false, reason: "not_json" });
  });

  it.each(["abc", "ab!d", "====", "a=bc", "YQ==YQ=="])("reports bad_base64 for %s", (input) => {
    expect(decodeBody(input, true)).toEqual({ ok: false, reason: "bad_base64" });
  });

  it("reports too_large for a plain body over the limit", () => {
    const body = JSON.stringify({ pad: "x".repeat(MAX_BODY_BYTES) });
    expect(decodeBody(body, false)).toEqual({ ok: false, reason: "too_large" });
  });

  it("reports too_large for a base64 body whose decoded size is over the limit", () => {
    const body = Buffer.alloc(MAX_BODY_BYTES + 1, 0x20).toString("base64");
    expect(decodeBody(body, true)).toEqual({ ok: false, reason: "too_large" });
  });

  it("accepts a body exactly at the limit", () => {
    const pad = "x".repeat(MAX_BODY_BYTES - '{"p":""}'.length);
    const body = `{"p":"${pad}"}`;
    expect(Buffer.byteLength(body)).toBe(MAX_BODY_BYTES);
    expect(decodeBody(body, false).ok).toBe(true);
  });
});
