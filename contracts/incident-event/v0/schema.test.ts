import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";

// ajv and ajv-formats are CommonJS; take the default export whichever way the loader hands it over.
const Ajv2020 = (Ajv2020Module as any).default ?? Ajv2020Module;
const addFormats = (addFormatsModule as any).default ?? addFormatsModule;

const here = new URL("./", import.meta.url);
const readJson = (rel: string): any => JSON.parse(readFileSync(new URL(rel, here), "utf8"));
const listJson = (rel: string): string[] =>
  readdirSync(new URL(rel, here)).filter((f) => f.endsWith(".json")).sort();

const schema = readJson("schema.json");
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validate = ajv.compile(schema);

type Expected = { keyword: string; instancePath: string; param?: Record<string, unknown> };

// The one rule each invalid example breaks. Every file in examples/invalid must be listed here.
// Events are oneOf(open, resolve), so ajv also reports the other branch's failures; we only
// require that the named rule is among the errors.
const invalidExpectations: Record<string, Expected> = {
  "missing-schema-version.json": { keyword: "required", instancePath: "", param: { missingProperty: "schemaVersion" } },
  "wrong-schema-version.json": { keyword: "const", instancePath: "/schemaVersion" },
  "unknown-top-level-field.json": { keyword: "additionalProperties", instancePath: "", param: { additionalProperty: "assignee" } },
  "missing-event-id.json": { keyword: "required", instancePath: "", param: { missingProperty: "eventId" } },
  "event-id-with-space.json": { keyword: "pattern", instancePath: "/eventId" },
  "missing-dedup-key.json": { keyword: "required", instancePath: "", param: { missingProperty: "dedupKey" } },
  "dedup-key-empty.json": { keyword: "pattern", instancePath: "/dedupKey" },
  "level-as-string.json": { keyword: "enum", instancePath: "/level" },
  "unknown-action.json": { keyword: "const", instancePath: "/action" },
  "open-without-level.json": { keyword: "required", instancePath: "", param: { missingProperty: "level" } },
  "level-3-from-adapter.json": { keyword: "enum", instancePath: "/level" },
  "level-0-on-open.json": { keyword: "enum", instancePath: "/level" },
  "level-on-resolve.json": { keyword: "additionalProperties", instancePath: "", param: { additionalProperty: "level" } },
  "source-kind-uppercase.json": { keyword: "pattern", instancePath: "/source/kind" },
  "source-extra-field.json": { keyword: "additionalProperties", instancePath: "/source", param: { additionalProperty: "region" } },
  "source-missing-ref.json": { keyword: "required", instancePath: "/source", param: { missingProperty: "ref" } },
  "summary-too-long.json": { keyword: "maxLength", instancePath: "/summary" },
  "summary-empty.json": { keyword: "minLength", instancePath: "/summary" },
  "summary-multiline.json": { keyword: "pattern", instancePath: "/summary" },
  "summary-ssml-markup.json": { keyword: "pattern", instancePath: "/summary" },
  "occurred-at-cloudwatch-raw-offset.json": { keyword: "pattern", instancePath: "/occurredAt" },
  "occurred-at-non-utc-offset.json": { keyword: "pattern", instancePath: "/occurredAt" },
  "occurred-at-missing-timezone.json": { keyword: "pattern", instancePath: "/occurredAt" },
  "details-not-object.json": { keyword: "type", instancePath: "/details" },
};

describe("incident-event v0 schema", () => {
  it("compiles in ajv strict mode", () => {
    expect(typeof validate).toBe("function");
  });

  it("pins schemaVersion to the folder name", () => {
    expect(schema.$defs.SchemaVersion.const).toBe("0");
    expect(schema.$id).toBe("urn:sirenus:contract:incident-event:v0");
  });

  it("has no field that could carry PII or on-call contact data", () => {
    const names: string[] = [];
    const walk = (node: unknown): void => {
      if (node && typeof node === "object") {
        const obj = node as Record<string, unknown>;
        if (obj.properties && typeof obj.properties === "object") names.push(...Object.keys(obj.properties));
        Object.values(obj).forEach(walk);
      }
    };
    walk(schema);
    const forbidden = /phone|email|name|contact|oncall|on_call|roster|user|person|assignee|tier/i;
    expect(names.filter((n) => forbidden.test(n))).toEqual([]);
  });
});

describe("valid examples", () => {
  const files = listJson("examples/valid/");
  it("exist", () => expect(files.length).toBeGreaterThan(0));
  it.each(files)("%s passes", (file) => {
    const ok = validate(readJson(`examples/valid/${file}`));
    expect(validate.errors ?? []).toEqual([]);
    expect(ok).toBe(true);
  });
});

describe("invalid examples", () => {
  const files = listJson("examples/invalid/");

  it("each file has exactly one expectation, and vice versa", () => {
    expect(files).toEqual(Object.keys(invalidExpectations).sort());
  });

  it.each(files)("%s fails on the rule in its name", (file) => {
    const expected = invalidExpectations[file];
    expect(expected, `no expectation for ${file}`).toBeDefined();
    expect(validate(readJson(`examples/invalid/${file}`))).toBe(false);
    const errors = validate.errors ?? [];
    const hit = errors.some(
      (e: any) =>
        e.keyword === expected.keyword &&
        e.instancePath === expected.instancePath &&
        Object.entries(expected.param ?? {}).every(([k, v]) => e.params?.[k] === v),
    );
    expect(hit, `expected ${JSON.stringify(expected)} in ${JSON.stringify(errors, null, 2)}`).toBe(true);
  });
});

describe("CloudWatch state.timestamp normalization (adapter rule)", () => {
  // CloudWatch alarm state-change events carry e.g. "2026-11-03T08:15:30.123+0000":
  // a numeric offset with no colon and no "Z". The schema stays strict; the adapter must
  // convert to UTC "Z" before emitting. This is the reference conversion.
  const normalize = (raw: string): string =>
    new Date(raw.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")).toISOString();

  const base = readJson("examples/valid/cloudwatch-open.json");
  const withTime = (occurredAt: string) => ({ ...base, occurredAt });

  it("rejects the raw CloudWatch timestamp", () => {
    expect(validate(withTime("2026-11-03T08:15:30.123+0000"))).toBe(false);
  });

  it.each([
    ["2026-11-03T08:15:30.123+0000", "2026-11-03T08:15:30.123Z"],
    ["2026-11-03T15:15:30.123+0700", "2026-11-03T08:15:30.123Z"],
    ["2026-11-03T03:15:30.123-0500", "2026-11-03T08:15:30.123Z"],
  ])("accepts %s once normalized to %s", (raw, expected) => {
    const normalized = normalize(raw);
    expect(normalized).toBe(expected);
    expect(validate(withTime(normalized))).toBe(true);
  });
});
