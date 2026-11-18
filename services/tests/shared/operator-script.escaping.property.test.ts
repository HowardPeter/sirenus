import { describe, expect, it } from "vitest";
import fc from "fast-check";
import { buildScript, type ScriptInput } from "../../shared/operator-script";

// Feature: voice-operator, Property 9
// Well-formed SSML with verbatim text for any summary and name.
// **Validates: Requirements 4.6**

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&apos;": "'",
};

/** Text nodes must carry no raw markup characters and only the five known entities. */
function decodeText(escaped: string): string {
  expect(escaped).not.toMatch(/[<>"']/);
  const stray = escaped.replace(/&(amp|lt|gt|quot|apos);/g, "");
  expect(stray).not.toContain("&");
  return escaped.replace(/&(amp|lt|gt|quot|apos);/g, (m) => ENTITIES[m] as string);
}

/**
 * Minimal well-formedness check for the Script shape: `<speak>` holding only
 * `<prosody rate="slow">` sentences. Returns the decoded text of each sentence.
 */
function parseSentences(ssml: string): string[] {
  expect(ssml.startsWith("<speak>")).toBe(true);
  expect(ssml.endsWith("</speak>")).toBe(true);
  const inner = ssml.slice("<speak>".length, -"</speak>".length);
  const sentences: string[] = [];
  const re = /<prosody rate="slow">([\s\S]*?)<\/prosody>/g;
  let rest = inner;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner)) !== null) {
    sentences.push(decodeText(m[1] as string));
    rest = rest.replace(m[0], "");
  }
  // Only separators between sentences remain outside prosody elements.
  expect(rest.trim()).toBe("");
  return sentences;
}

const unit = fc.oneof(
  fc.constantFrom("&", "<", ">", '"', "'", "&amp;", "&lt;", "</prosody>", "<speak>", ";"),
  fc.constantFrom("a", "Z", " ", "1", "é", "😀", ".", "\n"),
);
const text = fc.string({ unit, maxLength: 60 });

describe("Script_Builder escaping (P9)", () => {
  it("Feature: voice-operator, Property 9: well-formed SSML, summary and name read back verbatim", () => {
    fc.assert(
      fc.property(
        text,
        text,
        fc.constantFrom<ScriptInput["level"]>(0, 1, 2, 3),
        fc.constantFrom<ScriptInput["tier"]>(1, 2),
        fc.integer({ min: 0, max: 100_000 }),
        (summary, onCallName, level, tier, elapsedSeconds) => {
          const sentences = parseSentences(
            buildScript({ level, summary, elapsedSeconds, tier, onCallName }),
          );
          // Name sentence and summary sentence decode to exactly their input, plus fixed text only outside it.
          expect(sentences).toContain(`Calling ${onCallName}.`);
          expect(sentences).toContain(`${summary}.`);
        },
      ),
      { numRuns: 100 },
    );
  });
});
