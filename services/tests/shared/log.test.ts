import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { logError, logInfo, logWarn } from "../../shared/log";

describe("log helper", () => {
  let cap: ConsoleCapture;
  beforeEach(() => {
    cap = captureConsole();
  });
  afterEach(() => cap.restore());

  it("puts msg first, then fields in order", () => {
    logInfo("hello", { b: 1, a: 2 });
    expect(cap.lines()[0]?.raw).toBe('{"msg":"hello","b":1,"a":2}');
  });

  it("ignores a msg key in fields", () => {
    logInfo("real", { msg: "fake", x: 1 });
    expect(cap.lines()[0]?.raw).toBe('{"msg":"real","x":1}');
  });

  it("uses the console method matching severity", () => {
    logInfo("i");
    logWarn("w");
    logError("e");
    expect(cap.lines().map((l) => [l.method, l.parsed?.["msg"]])).toEqual([
      ["log", "i"],
      ["warn", "w"],
      ["error", "e"],
    ]);
  });

  it("adds no level key", () => {
    logInfo("i", { a: 1 });
    logWarn("w");
    logError("e");
    for (const l of cap.lines()) {
      expect(l.parsed).not.toHaveProperty("level");
      expect(l.parsed).not.toHaveProperty("severity");
    }
  });

  it("falls back for unserializable fields", () => {
    const circular: Record<string, unknown> = {};
    circular["self"] = circular;
    logError("bad", { circular });
    logWarn("big", { n: 10n });
    expect(cap.lines().map((l) => l.raw)).toEqual([
      '{"msg":"bad","logError":"unserializable"}',
      '{"msg":"big","logError":"unserializable"}',
    ]);
    expect(cap.lines()[0]?.method).toBe("error");
  });

  it("writes a single line even when values contain newlines", () => {
    logInfo("multi\nline", { text: "a\nb\r\nc" });
    expect(cap.lines()).toHaveLength(1);
    const raw = cap.lines()[0]?.raw ?? "";
    expect(raw).not.toMatch(/[\r\n]/);
    expect(cap.lines()[0]?.parsed).toEqual({ msg: "multi\nline", text: "a\nb\r\nc" });
  });
});
