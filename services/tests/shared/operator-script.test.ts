import { describe, expect, it } from "vitest";
import { buildScript, escapeSsml, type ScriptInput } from "../../shared/operator-script";
import { parseVoiceConfig } from "../../shared/operator-voice";

const P = (body: string) => `<prosody rate="slow">${body}</prosody>`;

describe("buildScript", () => {
  it("level 2 / tier 1 reads the fixed sentences in order (4.2, 4.3)", () => {
    const input: ScriptInput = {
      level: 2,
      summary: "Checkout error budget burning fast",
      elapsedSeconds: 75,
      tier: 1,
      onCallName: "Ada",
    };
    expect(buildScript(input)).toBe(
      "<speak>" +
        [
          P("This is The Operator. Sirenus has detected an incident."),
          P("Calling Ada."),
          P("Incident level two."),
          P("Checkout error budget burning fast."),
          P("The alarm fired 1 minute ago."),
          P("Press 1 to acknowledge. Press 9 to hear this again."),
        ].join(" ") +
        "</speak>",
    );
  });

  it("level 3 / tier 2 adds the primary-did-not-answer sentence after the name (4.4)", () => {
    const script = buildScript({
      level: 3,
      summary: "Checkout down",
      elapsedSeconds: 190,
      tier: 2,
      onCallName: "Grace",
    });
    const calling = script.indexOf("Calling Grace.");
    const unanswered = script.indexOf("The primary did not answer.");
    const level = script.indexOf("Incident level three.");
    expect(calling).toBeGreaterThan(-1);
    expect(unanswered).toBeGreaterThan(calling);
    expect(level).toBeGreaterThan(unanswered);
    expect(script).toContain("The alarm fired 3 minutes ago.");
  });

  it("tier 1 never says the primary did not answer (4.4)", () => {
    const script = buildScript({ level: 2, summary: "x", elapsedSeconds: 0, tier: 1, onCallName: "Ada" });
    expect(script).not.toContain("did not answer");
    expect(script).toContain("less than a minute ago");
  });

  it("escapes all five special characters in name and summary (4.6)", () => {
    const special = `a&b<c>d"e'f`;
    const escaped = "a&amp;b&lt;c&gt;d&quot;e&apos;f";
    expect(escapeSsml(special)).toBe(escaped);
    const script = buildScript({
      level: 2,
      summary: special,
      elapsedSeconds: 10,
      tier: 1,
      onCallName: special,
    });
    expect(script).toContain(`Calling ${escaped}.`);
    expect(script).toContain(P(`${escaped}.`));
    expect(script).not.toContain(special);
  });

  it("returns an identical Script for equal input (4.5)", () => {
    const input: ScriptInput = { level: 2, summary: "s", elapsedSeconds: 5, tier: 1, onCallName: "Ada" };
    expect(buildScript(input)).toBe(buildScript({ ...input }));
  });
});

describe("parseVoiceConfig", () => {
  const rejected = { ok: false, errorCode: "ParameterNotFound" };

  it("parses a valid JSON object (4.7)", () => {
    expect(parseVoiceConfig('{"voiceId":"Matthew","engine":"neural"}')).toEqual({
      ok: true,
      voice: { voiceId: "Matthew", engine: "neural" },
    });
  });

  it("ignores extra keys (4.7)", () => {
    expect(parseVoiceConfig('{"voiceId":"Matthew","engine":"neural","extra":1}')).toEqual({
      ok: true,
      voice: { voiceId: "Matthew", engine: "neural" },
    });
  });

  it.each([
    ["non-JSON", "not json"],
    ["JSON array", "[]"],
    ["JSON string", '"Matthew"'],
    ["JSON null", "null"],
    ["missing voiceId", '{"engine":"neural"}'],
    ["missing engine", '{"voiceId":"Matthew"}'],
    ["empty voiceId", '{"voiceId":"","engine":"neural"}'],
    ["empty engine", '{"voiceId":"Matthew","engine":""}'],
    ["non-string voiceId", '{"voiceId":5,"engine":"neural"}'],
    ["non-string engine", '{"voiceId":"Matthew","engine":null}'],
    ["non-string raw value", undefined],
  ])("rejects %s as ParameterNotFound (4.7)", (_name, raw) => {
    expect(parseVoiceConfig(raw)).toEqual(rejected);
  });
});
