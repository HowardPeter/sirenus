import { describe, expect, it } from "vitest";
import { cleanSummaryText, truncateReason } from "../../cloudwatch-adapter/clean.js";

describe("cleanSummaryText", () => {
  it("turns newline and tab into a single space", () => {
    expect(cleanSummaryText("high\nerror\trate")).toBe("high error rate");
    expect(cleanSummaryText("a\r\n\r\nb")).toBe("a b");
  });

  it("removes < and > before collapsing whitespace", () => {
    expect(cleanSummaryText("<b>Errors</b> a < b")).toBe("bErrors/b a b");
  });

  it("trims and collapses runs of spaces", () => {
    expect(cleanSummaryText("  a   b  ")).toBe("a b");
  });

  it("cuts to 140 code points without splitting a surrogate pair at the cut", () => {
    const input = "a".repeat(139) + "😀" + "tail";
    const out = cleanSummaryText(input);
    expect(Array.from(out)).toHaveLength(140);
    expect(out).toBe("a".repeat(139) + "😀");
    expect(out.length).toBe(141); // 139 + one pair of UTF-16 units
  });

  it("drops a pair that would start after code point 140", () => {
    const out = cleanSummaryText("a".repeat(140) + "😀");
    expect(out).toBe("a".repeat(140));
  });

  it("trims again after the cut", () => {
    expect(cleanSummaryText("a".repeat(139) + " b")).toBe("a".repeat(139));
  });

  it("returns an empty string when nothing is left", () => {
    expect(cleanSummaryText("")).toBe("");
    expect(cleanSummaryText(" \n\t ")).toBe("");
    expect(cleanSummaryText("<><>")).toBe("");
    expect(cleanSummaryText(undefined)).toBe("");
    expect(cleanSummaryText(42)).toBe("");
  });
});

describe("truncateReason", () => {
  it("keeps text of exactly 500 units", () => {
    const s = "a".repeat(500);
    expect(truncateReason(s)).toBe(s);
  });

  it("cuts 501 units to 500", () => {
    expect(truncateReason("a".repeat(501))).toBe("a".repeat(500));
  });

  it("drops a trailing lone high surrogate at the cut", () => {
    const out = truncateReason("a".repeat(499) + "😀");
    expect(out).toBe("a".repeat(499));
  });

  it("keeps a complete pair that ends exactly at 500", () => {
    const s = "a".repeat(498) + "😀";
    expect(truncateReason(s)).toBe(s);
  });
});
