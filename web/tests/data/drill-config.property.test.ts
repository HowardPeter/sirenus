import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseDrillConfig } from "../../src/data/live/drill-config";
import { callNotice, drillText } from "../../src/text/ui-text";

const RUNS = { numRuns: 100 };

const httpsUrl = fc
  .tuple(
    fc.stringMatching(/^[a-z][a-z0-9]{0,10}$/),
    fc.constantFrom("com", "io", "net"),
    fc.stringMatching(/^(\/[a-z0-9]{0,8}){0,3}$/),
  )
  .map(([host, tld, path]) => `https://${host}.${tld}${path}`);

// JSON round trip, so the expected value is what JSON.parse returns (e.g. -0 becomes 0).
const jsonValue = fc.jsonValue().map((v) => JSON.parse(JSON.stringify(v)) as unknown);

const notHttps = fc.oneof(
  fc.constant(undefined),
  fc.constant(null),
  fc.integer(),
  fc.boolean(),
  fc.array(fc.string(), { maxLength: 2 }),
  fc.string({ maxLength: 20 }).filter((s) => !/^https:\/\/[^/]/i.test(s.trim())),
  httpsUrl.map((u) => u.replace("https:", "http:")),
  fc.constantFrom("ftp://x.com", "https://", "//x.com"),
);

describe("Feature: control-room-drill, Property 1: discovery parse", () => {
  it("is on, with the given url and callMode, for an object with an https drillApiUrl (1.2, 1.7)", () => {
    fc.assert(
      fc.property(httpsUrl, jsonValue, fc.dictionary(fc.string(), jsonValue), (url, callMode, extra) => {
        const text = JSON.stringify({ ...extra, drillApiUrl: url, callMode });
        expect(parseDrillConfig(text)).toEqual({ status: "on", drillApiUrl: url, callMode });
      }),
      RUNS,
    );
  });

  it("is off when drillApiUrl is missing or not https (1.3)", () => {
    fc.assert(
      fc.property(notHttps, fc.dictionary(fc.string(), jsonValue), (bad, extra) => {
        const { drillApiUrl: _drop, ...rest } = extra;
        expect(parseDrillConfig(JSON.stringify({ ...rest, drillApiUrl: bad })).status).toBe("off");
        expect(parseDrillConfig(JSON.stringify(rest)).status).toBe("off");
      }),
      RUNS,
    );
  });

  it("is off for JSON that is not an object (1.3)", () => {
    const nonObject = fc.oneof(
      fc.array(jsonValue),
      fc.string(),
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
    );
    fc.assert(
      fc.property(nonObject, (value) => {
        expect(parseDrillConfig(JSON.stringify(value)).status).toBe("off");
      }),
      RUNS,
    );
  });

  it("never throws on any text and is off for non-JSON text (1.3)", () => {
    fc.assert(
      fc.property(fc.string(), (text) => {
        const result = parseDrillConfig(text);
        expect(["on", "off"]).toContain(result.status);
      }),
      RUNS,
    );
    fc.assert(
      fc.property(fc.constantFrom("<!doctype html><html></html>", "", "{", "nope"), (text) => {
        expect(parseDrillConfig(text).status).toBe("off");
      }),
      RUNS,
    );
  });
});

describe("Feature: control-room-drill, Property 2: call notice", () => {
  it("maps real and stub to their text (4.5)", () => {
    fc.assert(
      fc.property(fc.constantFrom("real", "stub"), (mode) => {
        expect(callNotice(mode)).toBe(drillText.callNotices[mode]);
      }),
      RUNS,
    );
  });

  it("gives the unknown text for any other callMode (1.7, 4.5)", () => {
    fc.assert(
      fc.property(
        jsonValue.filter((v) => v !== "real" && v !== "stub"),
        (mode) => {
          expect(callNotice(mode)).toBe(drillText.callNotices.unknown);
        },
      ),
      RUNS,
    );
  });

  it("follows callMode end to end from the parsed file (1.7, 4.5)", () => {
    fc.assert(
      fc.property(httpsUrl, fc.oneof(fc.constantFrom("real", "stub"), jsonValue), (url, mode) => {
        const parsed = parseDrillConfig(JSON.stringify({ drillApiUrl: url, callMode: mode }));
        if (parsed.status !== "on") throw new Error("expected on");
        const expected =
          mode === "real" || mode === "stub" ? drillText.callNotices[mode] : drillText.callNotices.unknown;
        expect(callNotice(parsed.callMode)).toBe(expected);
      }),
      RUNS,
    );
  });
});
