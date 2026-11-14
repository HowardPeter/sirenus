import type { ErrorObject } from "ajv";
import { describe, expect, it } from "vitest";
import { readInvalidExamples, readValidExamples } from "../support/contract-examples";
import { SAFE_PARAM_KEYS, toSafeErrors, validateIncidentEvent } from "../../shared/validator";

describe("validateIncidentEvent", () => {
  const valid = readValidExamples();
  const invalid = readInvalidExamples();

  it("finds example files", () => {
    expect(valid.length).toBeGreaterThan(0);
    expect(invalid.length).toBeGreaterThan(0);
  });

  it.each(valid.map((e) => [e.name, e.value] as const))("accepts valid example %s", (_n, value) => {
    const result = validateIncidentEvent(value);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.event).toBe(value);
  });

  it.each(invalid.map((e) => [e.name, e.value] as const))("rejects invalid example %s", (_n, value) => {
    const result = validateIncidentEvent(value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.length).toBeGreaterThan(0);
  });

  it("rejects non-object input", () => {
    for (const v of [null, undefined, 5, "x", []]) {
      expect(validateIncidentEvent(v).ok).toBe(false);
    }
  });
});

function err(over: Partial<ErrorObject>): ErrorObject {
  return {
    instancePath: "",
    schemaPath: "#",
    keyword: "k",
    params: {},
    message: "m",
    ...over,
  };
}

describe("toSafeErrors", () => {
  it("redacts additionalProperty so request keys are never echoed", () => {
    const [safe] = toSafeErrors([
      err({ keyword: "additionalProperties", params: { additionalProperty: "secret-key-from-request" } }),
    ]);
    expect(safe?.params).toEqual({});
    expect(JSON.stringify(safe)).not.toContain("secret-key-from-request");
  });

  it("keeps allow-listed params and drops others", () => {
    const [safe] = toSafeErrors([
      err({ params: { missingProperty: "eventId", limit: 3, type: "string", other: "x" } }),
    ]);
    expect(safe?.params).toEqual({ missingProperty: "eventId", limit: 3, type: "string" });
  });

  it("maps to the four keys", () => {
    const [safe] = toSafeErrors([err({ instancePath: "/a", keyword: "required", message: "boom" })]);
    expect(Object.keys(safe ?? {}).sort()).toEqual(["instancePath", "keyword", "message", "params"]);
    expect(safe).toMatchObject({ instancePath: "/a", keyword: "required", message: "boom" });
  });

  it("caps the list at 50 by default and honours a custom cap", () => {
    const many = Array.from({ length: 80 }, () => err({}));
    expect(toSafeErrors(many)).toHaveLength(50);
    expect(toSafeErrors(many, 10)).toHaveLength(10);
    expect(toSafeErrors(many, 0)).toHaveLength(0);
  });

  it("truncates message to 200 characters", () => {
    const [safe] = toSafeErrors([err({ message: "x".repeat(500) })]);
    expect(safe?.message).toHaveLength(200);
  });

  it("redacts real validator output", () => {
    const result = validateIncidentEvent({ leakedKeyName: "v" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(JSON.stringify(toSafeErrors(result.errors))).not.toContain("leakedKeyName");
    }
  });
});

describe("SAFE_PARAM_KEYS", () => {
  it("contains exactly the allow-list", () => {
    expect([...SAFE_PARAM_KEYS].sort()).toEqual(
      [
        "allowedValue",
        "allowedValues",
        "format",
        "limit",
        "missingProperty",
        "passingSchemas",
        "pattern",
        "type",
      ].sort(),
    );
    expect(SAFE_PARAM_KEYS.has("additionalProperty")).toBe(false);
  });
});
