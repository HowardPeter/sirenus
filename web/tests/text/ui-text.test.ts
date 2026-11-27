import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("ui-text.ts", () => {
  /** P8: no Vietnamese diacritic remains. Validates: Requirements 11.2 */
  it("P8: holds no Vietnamese diacritics", () => {
    const source = readFileSync("src/text/ui-text.ts", "utf8");
    const decomposed = source.normalize("NFD");
    expect(decomposed.match(/[\u0300-\u036f]|[đĐ]/g) ?? []).toEqual([]);
  });
});
