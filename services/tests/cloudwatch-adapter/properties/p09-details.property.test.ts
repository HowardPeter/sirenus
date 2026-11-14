// Feature: escalation-adapter, Property 9: Details hold only the three keys
// **Validates: Requirements 9.1, 9.2, 9.3, 9.4, 9.5, 9.6**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mappableAlarmEventArb, type AlarmEvent } from "../../support/generators";
import { toIncidentEvent } from "../../../cloudwatch-adapter/mapper";

// Fixed seed: every run replays the same 200 cases, so the suite cannot flake.
const RUNS = { numRuns: 200, seed: 20261108 };
const ALLOWED = ["alarmName", "region", "reason"];
const TOP_LEVEL = ["schemaVersion", "eventId", "action", "level", "dedupKey", "source", "summary", "occurredAt", "details"];

type Variant = "keep" | "absent" | "empty" | "nonString";
const variantArb: fc.Arbitrary<Variant> = fc.constantFrom<Variant>("keep", "keep", "absent", "empty", "nonString");
const nonStringArb: fc.Arbitrary<unknown> = fc.constantFrom<unknown>(1, 0, true, null, {}, [], ["x"]);

function endsWithHighSurrogate(text: string): boolean {
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xd800 && last <= 0xdbff;
}

function apply(target: Record<string, unknown>, key: string, variant: Variant, junk: unknown): void {
  if (variant === "absent") delete target[key];
  else if (variant === "empty") target[key] = "";
  else if (variant === "nonString") target[key] = junk;
}

/** A mappable event whose three source values are each kept, removed, emptied or made non-string. */
const variedEventArb = fc
  .record({
    event: mappableAlarmEventArb,
    name: variantArb,
    region: variantArb,
    reason: variantArb,
    junk: nonStringArb,
    // Unique marker strings planted in fields that must never be copied.
    marker: fc.string({ minLength: 8, maxLength: 16, unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz".split("")) }),
  })
  .map(({ event, name, region, reason, junk, marker }) => {
    const cw = structuredClone(event) as AlarmEvent;
    const detail = cw["detail"] as Record<string, unknown>;
    const state = detail["state"] as Record<string, unknown>;
    const configuration = detail["configuration"] as Record<string, unknown>;
    apply(detail, "alarmName", name, junk);
    apply(cw, "region", region, junk);
    apply(state, "reason", reason, junk);
    const unique = `zz${marker}zz`;
    configuration["plantedConfig"] = unique;
    state["reasonData"] = JSON.stringify({ planted: unique });
    detail["plantedExtra"] = unique;
    cw["plantedTop"] = unique;
    return { cw, unique };
  });

describe("Feature: escalation-adapter, Property 9: Details hold only the three keys", () => {
  it("has only the allowed keys, each present iff its source is a non-empty string", () => {
    fc.assert(
      fc.property(variedEventArb, ({ cw }) => {
        const result = toIncidentEvent(cw);
        if ("skip" in result) return;
        const details = result.details ?? {};
        const detail = cw["detail"] as Record<string, unknown>;
        const state = detail["state"] as Record<string, unknown>;
        const sources: Record<string, unknown> = {
          alarmName: detail["alarmName"],
          region: cw["region"],
          reason: state["reason"],
        };
        for (const key of Object.keys(details)) expect(ALLOWED).toContain(key);
        for (const key of ALLOWED) {
          const src = sources[key];
          const usable = typeof src === "string" && src !== "";
          expect(key in details).toBe(usable);
          if (usable && key !== "reason") expect((details as Record<string, unknown>)[key]).toBe(src);
        }
        for (const value of Object.values(details)) expect(typeof value).toBe("string");
      }),
      RUNS,
    );
  });

  it("reason is at most 500 UTF-16 units, a prefix of the source, with no trailing lone high surrogate", () => {
    fc.assert(
      fc.property(variedEventArb, ({ cw }) => {
        const result = toIncidentEvent(cw);
        if ("skip" in result) return;
        const reason = (result.details as Record<string, unknown> | undefined)?.["reason"];
        if (reason === undefined) return;
        const src = ((cw["detail"] as Record<string, unknown>)["state"] as Record<string, unknown>)["reason"] as string;
        expect(typeof reason).toBe("string");
        const text = reason as string;
        expect(text.length).toBeLessThanOrEqual(500);
        expect(src.startsWith(text)).toBe(true);
        if (src.length <= 500) {
          expect(text).toBe(src);
        } else {
          // The cut never splits a surrogate pair: a high surrogate at the end must not
          // have been paired with the next source unit.
          const next = src.charCodeAt(text.length);
          const splitsPair = endsWithHighSurrogate(text) && next >= 0xdc00 && next <= 0xdfff;
          expect(splitsPair).toBe(false);
        }
      }),
      RUNS,
    );
  });

  it("never splits a surrogate pair at the 500-unit cut (fixed examples)", () => {
    const cases = [
      { src: "a".repeat(499) + "\u{1F600}" + "b", expected: "a".repeat(499) },
      { src: "a".repeat(498) + "\u{1F600}" + "b", expected: "a".repeat(498) + "\u{1F600}" },
      { src: "a".repeat(498) + "\uD83D\uD83D\uDE00", expected: "a".repeat(498) + "\uD83D" },
      { src: "a".repeat(499) + "\uD83D" + "b", expected: "a".repeat(499) },
    ];
    for (const { src, expected } of cases) {
      const cw = structuredClone(fc.sample(mappableAlarmEventArb, { numRuns: 1, seed: 1 })[0]) as AlarmEvent;
      ((cw["detail"] as Record<string, unknown>)["state"] as Record<string, unknown>)["reason"] = src;
      const result = toIncidentEvent(cw);
      if ("skip" in result) throw new Error("expected a mappable event");
      expect((result.details as Record<string, unknown>)["reason"]).toBe(expected);
    }
  });

  it("details is {} when no key has a value", () => {
    fc.assert(
      fc.property(mappableAlarmEventArb, fc.constantFrom<Variant>("absent", "empty", "nonString"), nonStringArb, (event, variant, junk) => {
        const cw = structuredClone(event) as AlarmEvent;
        const detail = cw["detail"] as Record<string, unknown>;
        // Keep alarmName so the summary still has a fallback; blank only the description-free path is not needed.
        const configuration = detail["configuration"] as Record<string, unknown>;
        configuration["description"] = "described";
        apply(detail, "alarmName", variant, junk);
        apply(cw, "region", variant, junk);
        apply(detail["state"] as Record<string, unknown>, "reason", variant, junk);
        const result = toIncidentEvent(cw);
        expect("skip" in result).toBe(false);
        if ("skip" in result) return;
        expect(result.details).toEqual({});
      }),
      RUNS,
    );
  });

  it("copies nothing from configuration, reasonData or other fields, and adds no top-level fields", () => {
    fc.assert(
      fc.property(variedEventArb, ({ cw, unique }) => {
        const result = toIncidentEvent(cw);
        if ("skip" in result) return;
        expect(JSON.stringify(result.details ?? {})).not.toContain(unique);
        for (const key of Object.keys(result)) expect(TOP_LEVEL).toContain(key);
      }),
      RUNS,
    );
  });
});
