import { describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  DEFAULT_OUTPUTS_PATH,
  DEFAULT_TIMEOUT_SECONDS,
  parseArgs,
  type Mode,
} from "../../src/core/args.ts";

const NAME_CHARS = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-".split("");
const validName = fc
  .array(fc.constantFrom(...NAME_CHARS), { minLength: 1, maxLength: 64 })
  .map((cs) => cs.join(""));
const mode = fc.constantFrom<Mode>("show", "probe", "retained");
const positiveNumberText = fc.oneof(
  fc.integer({ min: 1, max: 1_000_000 }).map(String),
  fc.tuple(fc.integer({ min: 0, max: 1000 }), fc.integer({ min: 1, max: 999 })).map(([a, b]) => `${a}.${b}`),
);
const outputsPath = fc.stringMatching(/^[a-z0-9_/.]{1,30}$/);

describe("Feature: fake-device, Property 9: valid settings round-trip through parsing", () => {
  /** **Validates: Requirements 1.1, 1.3, 1.5** */
  it("returns the mode, name, outputs path and timeout that were rendered", () => {
    fc.assert(
      fc.property(
        mode,
        validName,
        positiveNumberText,
        outputsPath,
        fc.boolean(),
        fc.boolean(),
        (m, name, timeout, outputs, color, modeFirst) => {
          const flags = ["--name", name, "--timeout", timeout, "--outputs", outputs];
          const argv = modeFirst ? [m, ...flags] : [...flags, m];
          const r = parseArgs(argv, color);
          expect(r.ok).toBe(true);
          if (!r.ok) return;
          expect(r.settings).toEqual({
            mode: m,
            name,
            timeoutSeconds: Number(timeout),
            outputsPath: outputs,
            color,
          });
        },
      ),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 1.2, 1.3, 1.4, 1.5** */
  it("applies defaults when flags and mode are omitted", () => {
    fc.assert(
      fc.property(mode, (m) => {
        const r = parseArgs([m]);
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(r.settings.name).toBe("sim-1");
        expect(r.settings.outputsPath).toBe(DEFAULT_OUTPUTS_PATH);
        expect(r.settings.timeoutSeconds).toBe(m === "show" ? null : DEFAULT_TIMEOUT_SECONDS[m]);
      }),
      { numRuns: 100 },
    );
    const none = parseArgs([]);
    expect(none.ok && none.settings.mode).toBe("show");
  });
});

const badChar = fc.constantFrom(" ", ".", "/", ":", "$", "é", "😀", "\n", "=", "@");
const invalidName = fc.oneof(
  // a bad character inside an otherwise valid name; starts with a letter so it is not read as a flag
  fc
    .tuple(fc.constantFrom("a", "Z", "7"), validName, badChar, validName)
    .map(([h, a, b, c]) => `${h}${a}${b}${c}`),
  fc.constant(""),
  fc.integer({ min: 65, max: 120 }).map((n) => "a".repeat(n)),
);

const invalidTimeout = fc.oneof(
  fc.constantFrom("0", "0.0", "-1", "-0.5", "abc", "", "1e3", "Infinity", "NaN", "1,5", "5s", " 5", "0x10"),
  fc.integer({ min: 1, max: 100000 }).map((n) => `-${n}`),
  fc.stringMatching(/^[a-z]{1,10}$/),
);

const unknownFlag = fc
  .stringMatching(/^[a-z]{1,12}$/)
  .filter((s) => !["name", "outputs", "timeout"].includes(s))
  .chain((s) => fc.constantFrom(`--${s}`, `-${s}`));

describe("Feature: fake-device, Property 10: invalid name, timeout or flag returns a named error", () => {
  /** **Validates: Requirements 2.2** */
  it("rejects any invalid name and names it", () => {
    fc.assert(
      fc.property(mode, invalidName, (m, name) => {
        const r = parseArgs([m, "--name", name]);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error.kind).toBe("invalid-name");
        expect(r.error.value).toBe(name);
        expect(r.error.message).toContain(name);
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 2.3** */
  it("rejects any non-positive or non-numeric timeout and names it", () => {
    fc.assert(
      fc.property(mode, invalidTimeout, (m, t) => {
        const r = parseArgs([m, "--timeout", t]);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error.kind).toBe("invalid-timeout");
        expect(r.error.value).toBe(t);
        expect(r.error.message).toContain(t);
      }),
      { numRuns: 100 },
    );
  });

  /** **Validates: Requirements 2.4** */
  it("rejects any unknown flag and names it", () => {
    fc.assert(
      fc.property(mode, unknownFlag, fc.boolean(), (m, flag, withValue) => {
        const argv = withValue ? [m, flag, "x"] : [m, flag];
        const r = parseArgs(argv);
        expect(r.ok).toBe(false);
        if (r.ok) return;
        expect(r.error.kind).toBe("unknown-flag");
        expect(r.error.value).toBe(flag);
        expect(r.error.message).toContain(flag);
      }),
      { numRuns: 100 },
    );
  });
});
