/** Text cleaning for `summary` and `details.reason`. Pure; never throws. */

const SUMMARY_MAX_CODE_POINTS = 140;
const REASON_MAX_UNITS = 500;

/** C0 (U+0000 to U+001F), DEL (U+007F) and C1 (U+0080 to U+009F). */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/gu;

/** Cleans text for `summary`. Returns "" when nothing is left. */
export function cleanSummaryText(raw: unknown): string {
  if (typeof raw !== "string") {
    return "";
  }
  // Order matters: `<` and `>` go before the whitespace collapse, so "a < b" becomes "a b".
  const collapsed = raw
    .replace(CONTROL_CHARS, " ")
    .replace(/[<>]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  // Array.from iterates by code point, so a surrogate pair is never split.
  return Array.from(collapsed).slice(0, SUMMARY_MAX_CODE_POINTS).join("").trim();
}

/** Cuts `reason` to at most 500 UTF-16 units without splitting a surrogate pair. */
export function truncateReason(raw: string): string {
  if (raw.length <= REASON_MAX_UNITS) {
    return raw;
  }
  const cut = raw.slice(0, REASON_MAX_UNITS);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
