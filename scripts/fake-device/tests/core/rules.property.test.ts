import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import fc from "fast-check";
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

const RUNS = { numRuns: 100 };

const incidentIdArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,80}$/);
const seqArb = fc.integer({ min: 1, max: 2147483647 });
const levelArb = fc.constantFrom<0 | 1 | 2 | 3>(0, 1, 2, 3);
const atArb = fc
  .date({ min: new Date("2000-01-01T00:00:00Z"), max: new Date("2100-01-01T00:00:00Z"), noInvalidDate: true })
  .map((d) => d.toISOString());

const messageArb: fc.Arbitrary<DeviceSignalV0> = fc.record({
  schemaVersion: fc.constant("0" as const),
  level: levelArb,
  incidentId: incidentIdArb,
  seq: seqArb,
  at: atArb,
});

const stateArb: fc.Arbitrary<AppliedState> = fc.option(messageArb, { nil: null });

const payload = (m: unknown): string => JSON.stringify(m);

/** Non-empty payloads that are not valid JSON. */
const notJsonArb = fc.string({ minLength: 1 }).filter((s) => {
  try {
    JSON.parse(s);
    return false;
  } catch {
    return true;
  }
});

/** Valid JSON that breaks the contract in one named way. */
const schemaBreakArb: fc.Arbitrary<string> = fc
  .tuple(
    messageArb,
    fc.constantFrom(
      "level-out-of-range",
      "level-as-string",
      "seq-zero",
      "seq-too-large",
      "seq-fraction",
      "wrong-version",
      "extra-field",
      "missing-field",
      "bad-incident-id",
      "bad-at",
    ),
    fc.constantFrom("schemaVersion", "level", "incidentId", "seq", "at"),
  )
  .map(([m, kind, field]) => {
    const o: Record<string, unknown> = { ...m };
    switch (kind) {
      case "level-out-of-range":
        o.level = 4;
        break;
      case "level-as-string":
        o.level = String(m.level);
        break;
      case "seq-zero":
        o.seq = 0;
        break;
      case "seq-too-large":
        o.seq = 2147483648;
        break;
      case "seq-fraction":
        o.seq = m.seq + 0.5;
        break;
      case "wrong-version":
        o.schemaVersion = "1";
        break;
      case "extra-field":
        o.calmMode = true;
        break;
      case "missing-field":
        delete o[field];
        break;
      case "bad-incident-id":
        o.incidentId = "has:colon";
        break;
      case "bad-at":
        o.at = m.at.replace("Z", "+02:00");
        break;
    }
    return JSON.stringify(o);
  });

const invalidPayloadArb = fc.oneof(notJsonArb, schemaBreakArb);

describe("Feature: fake-device, message rules properties", () => {
  it("Property 1: invalid payload gives invalid and leaves the state unchanged", () => {
    // **Validates: Requirements 5.3, 5.4**
    fc.assert(
      fc.property(stateArb, invalidPayloadArb, (state, text) => {
        const result = step(state, text, validate);
        expect(result.decision).toEqual({ kind: "invalid" });
        expect(result.state).toBe(state);
      }),
      RUNS,
    );
  });

  it("Property 2: lower seq of the same incident is dropped and the state is unchanged", () => {
    // **Validates: Requirements 5.5**
    fc.assert(
      fc.property(
        messageArb.filter((m) => m.seq > 1),
        levelArb,
        atArb,
        fc.nat(),
        (state, level, at, k) => {
          const lower = 1 + (k % (state.seq - 1));
          const m: DeviceSignalV0 = { ...state, level, at, seq: lower };
          const result = step(state, payload(m), validate);
          expect(result.decision).toEqual({ kind: "dropped", message: m });
          expect(result.state).toBe(state);
        },
      ),
      RUNS,
    );
  });

  it("Property 3: equal or higher seq of the same incident is applied and becomes the state", () => {
    // **Validates: Requirements 5.6**
    fc.assert(
      fc.property(messageArb, levelArb, atArb, fc.nat(), (state, level, at, k) => {
        const seq = state.seq + (k % (2147483647 - state.seq + 1));
        const m: DeviceSignalV0 = { ...state, level, at, seq };
        const result = step(state, payload(m), validate);
        expect(result.decision).toEqual({ kind: "applied", message: m });
        expect(result.state).toEqual(m);
      }),
      RUNS,
    );
  });

  it("Property 4: no state or another incident applies whatever the seq", () => {
    // **Validates: Requirements 5.7**
    fc.assert(
      fc.property(stateArb, messageArb, (state, m) => {
        fc.pre(state === null || state.incidentId !== m.incidentId);
        const result = step(state, payload(m), validate);
        expect(result.decision).toEqual({ kind: "applied", message: m });
        expect(result.state).toEqual(m);
      }),
      RUNS,
    );
  });

  it("Property 5: empty payload gives no signal and clears the state", () => {
    // **Validates: Requirements 5.1, 5.2**
    fc.assert(
      fc.property(stateArb, fc.constantFrom<string | Uint8Array>("", new Uint8Array(0)), (state, empty) => {
        const result = step(state, empty, validate);
        expect(result.decision).toEqual({ kind: "no-signal" });
        expect(result.state).toBeNull();
      }),
      RUNS,
    );
  });
});

describe("Feature: fake-device, Property 13: contract examples", () => {
  const listExamples = (folder: "valid" | "invalid"): string[] =>
    readdirSync(new URL(`examples/${folder}/`, contractDir)).filter((f) => f.endsWith(".json"));
  const read = (folder: string, file: string): string =>
    readFileSync(new URL(`examples/${folder}/${file}`, contractDir), "utf8");

  it("Property 13: every valid example is applied and every invalid one is invalid, from any state", () => {
    // **Validates: Requirements 5.4**
    const valid = listExamples("valid");
    const invalid = listExamples("invalid");
    expect(valid.length).toBeGreaterThan(0);
    expect(invalid.length).toBeGreaterThan(0);

    // Valid examples start from no state: with any prior state the seq rule may legitimately drop.
    for (const file of valid) {
      expect(step(null, read("valid", file), validate).decision.kind, file).toBe("applied");
    }
    fc.assert(
      fc.property(stateArb, fc.constantFrom(...invalid), (state, file) => {
        const result = step(state, read("invalid", file), validate);
        expect(result.decision.kind, file).toBe("invalid");
        expect(result.state).toBe(state);
      }),
      RUNS,
    );
  });
});
