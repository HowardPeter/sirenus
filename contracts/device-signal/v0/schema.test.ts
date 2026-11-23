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
const invalidExpectations: Record<string, Expected> = {
  "missing-schema-version.json": { keyword: "required", instancePath: "", param: { missingProperty: "schemaVersion" } },
  "wrong-schema-version.json": { keyword: "const", instancePath: "/schemaVersion" },
  "unknown-field-calm-mode.json": { keyword: "additionalProperties", instancePath: "", param: { additionalProperty: "calm_mode" } },
  "level-4.json": { keyword: "enum", instancePath: "/level" },
  "level-as-string.json": { keyword: "enum", instancePath: "/level" },
  "missing-incident-id.json": { keyword: "required", instancePath: "", param: { missingProperty: "incidentId" } },
  "incident-id-with-colon.json": { keyword: "pattern", instancePath: "/incidentId" },
  "incident-id-too-long.json": { keyword: "pattern", instancePath: "/incidentId" },
  "seq-zero.json": { keyword: "minimum", instancePath: "/seq" },
  "seq-not-integer.json": { keyword: "type", instancePath: "/seq" },
  "seq-too-large.json": { keyword: "maximum", instancePath: "/seq" },
  "missing-at.json": { keyword: "required", instancePath: "", param: { missingProperty: "at" } },
  "at-missing-timezone.json": { keyword: "pattern", instancePath: "/at" },
  "at-non-utc-offset.json": { keyword: "pattern", instancePath: "/at" },
};

describe("device-signal v0 schema", () => {
  it("compiles in ajv strict mode", () => {
    expect(typeof validate).toBe("function");
  });

  it("pins schemaVersion to the folder name", () => {
    expect(schema.$defs.SchemaVersion.const).toBe("0");
    expect(schema.$id).toBe("urn:sirenus:contract:device-signal:v0");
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
    const forbidden = /phone|email|name|contact|oncall|on_call|roster|user|person|assignee|tier|summary/i;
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

describe("payload size (device rule)", () => {
  // The largest valid message must fit a 256-byte MQTT buffer (PubSubClient's default packet size
  // also holds the topic and headers, so the payload keeps a wide margin).
  it("the largest valid message is under 256 bytes compact", () => {
    const max = readJson("examples/valid/max-size.json");
    expect(validate(max)).toBe(true);
    expect(max.incidentId).toHaveLength(80);
    expect(max.seq).toBe(2147483647);
    expect(Buffer.byteLength(JSON.stringify(max), "utf8")).toBeLessThan(256);
  });
});
