import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { step } from "../../src/core/rules.ts";
import type { AppliedState } from "../../src/core/rules.ts";
import type { DeviceSignalV0 } from "../../../../contracts/device-signal/v0/types.ts";

// ajv and ajv-formats are CommonJS; take the default export whichever way the loader hands it over.
const Ajv2020 = (Ajv2020Module as any).default ?? Ajv2020Module;
const addFormats = (addFormatsModule as any).default ?? addFormatsModule;

const contractDir = new URL("../../../../contracts/device-signal/v0/", import.meta.url);
const schema = JSON.parse(readFileSync(new URL("schema.json", contractDir), "utf8"));
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validate = ajv.compile(schema) as (data: unknown) => boolean;

const listExamples = (folder: "valid" | "invalid"): string[] =>
  readdirSync(new URL(`examples/${folder}/`, contractDir))
    .filter((f) => f.endsWith(".json"))
    .sort();
const readExample = (folder: string, file: string): string =>
  readFileSync(new URL(`examples/${folder}/${file}`, contractDir), "utf8");

const msg = (incidentId: string, seq: number, level: 0 | 1 | 2 | 3 = 2): DeviceSignalV0 => ({
  schemaVersion: "0",
  level,
  incidentId,
  seq,
  at: "2026-11-19T08:15:42.317Z",
});
const payload = (m: DeviceSignalV0): string => JSON.stringify(m);

describe("message rules: contract examples (5.4)", () => {
  it("has examples in both folders", () => {
    expect(listExamples("valid").length).toBeGreaterThan(0);
    expect(listExamples("invalid").length).toBeGreaterThan(0);
  });

  it.each(listExamples("valid"))("valid/%s is applied", (file) => {
    const result = step(null, readExample("valid", file), validate);
    expect(result.decision.kind).toBe("applied");
    expect(result.state).toEqual(JSON.parse(readExample("valid", file)));
  });

  it.each(listExamples("invalid"))("invalid/%s is invalid and keeps the state", (file) => {
    const state = msg("inc-a", 3);
    const result = step(state, readExample("invalid", file), validate);
    expect(result.decision.kind).toBe("invalid");
    expect(result.state).toBe(state);
  });
});

describe("message rules: no signal (5.1, 5.2)", () => {
  it("empty string is no-signal and clears the state", () => {
    const result = step(msg("inc-a", 5), "", validate);
    expect(result.decision).toEqual({ kind: "no-signal" });
    expect(result.state).toBeNull();
  });

  it("empty bytes are no-signal", () => {
    expect(step(msg("inc-a", 5), new Uint8Array(0), validate).decision.kind).toBe("no-signal");
  });

  it("empty payload with no state stays no-signal with null state", () => {
    const result = step(null, "", validate);
    expect(result.decision.kind).toBe("no-signal");
    expect(result.state).toBeNull();
  });

  it("after no-signal an old seq of the same incident applies again", () => {
    const cleared = step(msg("inc-a", 5), "", validate).state;
    expect(step(cleared, payload(msg("inc-a", 1)), validate).decision.kind).toBe("applied");
  });
});

describe("message rules: invalid payloads (5.3, 5.4)", () => {
  it.each([
    ["not JSON", "{not json"],
    ["whitespace only", "   "],
    ["JSON null", "null"],
    ["JSON array", "[]"],
    ["schema failure", JSON.stringify({ ...msg("inc-a", 1), level: 9 })],
    ["unknown field", JSON.stringify({ ...msg("inc-a", 1), extra: true })],
  ])("%s is invalid, never no-signal, and state is unchanged", (_name, text) => {
    const state = msg("inc-a", 4);
    const result = step(state, text, validate);
    expect(result.decision).toEqual({ kind: "invalid" });
    expect(result.state).toBe(state);
  });

  it("invalid payload with null state keeps null", () => {
    expect(step(null, "{bad", validate).state).toBeNull();
  });

  it("accepts a Uint8Array payload", () => {
    const m = msg("inc-a", 1);
    const result = step(null, new TextEncoder().encode(payload(m)), validate);
    expect(result.decision).toEqual({ kind: "applied", message: m });
  });

  it("invalid UTF-8 bytes are invalid, not a throw", () => {
    const result = step(null, new Uint8Array([0xff, 0xfe, 0x7b]), validate);
    expect(result.decision.kind).toBe("invalid");
  });
});

describe("message rules: seq rule (5.5, 5.6, 5.7)", () => {
  const state: AppliedState = msg("inc-a", 5, 2);

  it("lower seq of the same incident is dropped; state unchanged", () => {
    const m = msg("inc-a", 4, 3);
    const result = step(state, payload(m), validate);
    expect(result.decision).toEqual({ kind: "dropped", message: m });
    expect(result.state).toBe(state);
  });

  it("equal seq of the same incident is applied", () => {
    const m = msg("inc-a", 5, 2);
    const result = step(state, payload(m), validate);
    expect(result.decision).toEqual({ kind: "applied", message: m });
    expect(result.state).toEqual(m);
  });

  it("higher seq of the same incident is applied and becomes the state", () => {
    const m = msg("inc-a", 6, 3);
    const result = step(state, payload(m), validate);
    expect(result.decision).toEqual({ kind: "applied", message: m });
    expect(result.state).toEqual(m);
  });

  it("a different incident with a lower seq is applied", () => {
    const m = msg("inc-b", 1, 1);
    const result = step(state, payload(m), validate);
    expect(result.decision).toEqual({ kind: "applied", message: m });
    expect(result.state).toEqual(m);
  });

  it("a different incident with a higher seq is applied", () => {
    expect(step(state, payload(msg("inc-b", 99)), validate).decision.kind).toBe("applied");
  });

  it("with no state, any seq is applied", () => {
    expect(step(null, payload(msg("inc-a", 1)), validate).decision.kind).toBe("applied");
  });

  it("returning to the previous incident after another one compares against the new state", () => {
    const afterB = step(state, payload(msg("inc-b", 1)), validate).state;
    expect(step(afterB, payload(msg("inc-a", 2)), validate).decision.kind).toBe("applied");
  });

  it("level 0 close message with a lower seq is still dropped for the same incident", () => {
    expect(step(state, payload(msg("inc-a", 2, 0)), validate).decision.kind).toBe("dropped");
  });
});
