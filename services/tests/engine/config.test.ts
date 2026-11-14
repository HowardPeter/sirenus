import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { parseWaitSeconds, readStateMachineArn, readTableName, readTierWaits } from "../../engine/config";

describe("readTierWaits", () => {
  it("reads both waits as configured", () => {
    expect(readTierWaits({ TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" })).toEqual({
      ok: true,
      waits: { tier1Seconds: 30, tier2Seconds: 45 },
    });
  });

  it("rejects a missing wait and names the variable", () => {
    expect(readTierWaits({ TIER2_WAIT_SECONDS: "30" })).toEqual({
      ok: false,
      variable: "TIER1_WAIT_SECONDS",
    });
    expect(readTierWaits({ TIER1_WAIT_SECONDS: "30" })).toEqual({
      ok: false,
      variable: "TIER2_WAIT_SECONDS",
    });
  });

  it.each(["", "0", "-5", "1.5", "abc", " 30", "30s", "1e3", "+5", "0x10", "99999999999999999999"])(
    "rejects %j",
    (raw) => {
      expect(parseWaitSeconds(raw)).toBeUndefined();
      expect(readTierWaits({ TIER1_WAIT_SECONDS: raw, TIER2_WAIT_SECONDS: "30" }).ok).toBe(false);
    },
  );

  it("accepts every positive safe integer written in plain digits", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), (n) => {
        expect(parseWaitSeconds(String(n))).toBe(n);
      }),
    );
  });
});

describe("table and state machine configuration", () => {
  it("reads TABLE_NAME and STATE_MACHINE_ARN", () => {
    expect(readTableName({ TABLE_NAME: "t" })).toBe("t");
    expect(readStateMachineArn({ STATE_MACHINE_ARN: "arn" })).toBe("arn");
  });

  it("throws naming the variable when missing or empty", () => {
    expect(() => readTableName({})).toThrow("TABLE_NAME");
    expect(() => readStateMachineArn({ STATE_MACHINE_ARN: "" })).toThrow("STATE_MACHINE_ARN");
  });
});
