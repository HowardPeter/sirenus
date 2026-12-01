// @vitest-environment node
/** Dark level variables (control-room-ux task 2; requirements 5.3, 5.4; ui.md "Theme", contrast). */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cssVariablesResolver, theme } from "../../src/styles/theme";

const css = readFileSync(resolve(__dirname, "../../src/styles/levels.css"), "utf8");

function vars(level: number): Record<string, string> {
  const block = new RegExp(`\\[data-level="${level}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? "";
  return Object.fromEntries([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

function rgb(hex: string): [number, number, number] {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex)
    .map((c) => c / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

describe("level variables", () => {
  it("defines the same variable names for every level", () => {
    const names = Object.keys(vars(0)).sort();
    for (const level of [1, 2, 3]) expect(Object.keys(vars(level)).sort()).toEqual(names);
  });

  it("keeps dark surfaces at every level and tints the page red at level 3 (5.3, dark theme 2026-11-30)", () => {
    for (const level of [0, 1, 2, 3]) {
      for (const name of ["--bg", "--surface"]) expect(luminance(vars(level)[name]!), `level ${level} ${name}`).toBeLessThan(0.05);
      expect(luminance(vars(level)["--text"]!)).toBeGreaterThan(0.6);
    }
    const [r, g, b] = rgb(vars(3)["--bg"]!);
    expect(vars(3)["--bg"]).not.toBe(vars(2)["--bg"]);
    expect(r).toBeGreaterThan(g);
    expect(r).toBeGreaterThan(b);
  });

  it("makes the level 3 status area solid red with white text (5.3)", () => {
    const [r, g, b] = rgb(vars(3)["--status-bg"]!);
    expect(r).toBeGreaterThan(150);
    expect(g).toBeLessThan(60);
    expect(b).toBeLessThan(60);
    expect(vars(3)["--status-text"]).toBe("#ffffff");
  });

  it("uses an amber accent and an amber-tinted status area at level 1 (5.4)", () => {
    for (const name of ["--accent", "--status-bg"]) {
      const [r, g, b] = rgb(vars(1)[name]!);
      expect(r).toBeGreaterThan(g);
      expect(g).toBeGreaterThan(b);
      expect(g).toBeGreaterThan(r * 0.4);
    }
  });

  it("keeps text contrast at least 4.5:1 on every background of every level", () => {
    for (const level of [0, 1, 2, 3]) {
      const v = vars(level);
      for (const bg of ["--bg", "--surface"]) {
        for (const fg of ["--text", "--muted", "--accent"]) {
          expect(contrast(v[fg]!, v[bg]!), `level ${level} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(contrast(v["--status-text"]!, v["--status-bg"]!), `level ${level} status`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("theme", () => {
  it("maps Mantine colors to the level variables only", () => {
    const dark = cssVariablesResolver(theme as never).dark;
    expect(Object.keys(dark).length).toBeGreaterThan(0);
    for (const value of Object.values(dark)) expect(value).toMatch(/^var\(--[\w-]+\)$/);
    // ui.md "Style reference": Mantine's palette holds real values, never a CSS variable.
    expect(theme.colors?.level?.every((shade) => /^#[0-9a-f]{6}$/i.test(shade))).toBe(true);
    // Filled buttons take the text color on every level; the accent stays on level elements.
    expect(dark["--mantine-primary-color-filled"]).toBe("var(--text)");
  });
});
