import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  SCENARIOS,
  durationSeconds,
  fisTotalSeconds,
  getScenario,
  listScenarios,
  loadScenarios,
  parseScenario,
} from "../../src/drill/scenarios.js";

const dir = join(import.meta.dirname, "../../scenarios");
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
const raws = files.map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as unknown);

const words = (s: string) => s.trim().split(/\s+/).length;
const sentences = (s: string) => s.split(/[.!?]+(?:\s+|$)/).filter((x) => x.trim() !== "").length;


const MAX_DURATION: Record<string, number> = { "the-regex": 300, "the-slow-morning": 300 };

describe("scenario files", () => {
  it("has at least one file and they load together (unique ids and order)", () => {
    expect(files.length).toBeGreaterThan(0);
    expect(() => loadScenarios(raws)).not.toThrow();
  });

  it("has exactly two scenarios, each with its own page alarm key", () => {
    expect(SCENARIOS.map((s) => s.id)).toEqual(["the-regex", "the-slow-morning"]);
    expect(SCENARIOS.map((s) => s.pageAlarm)).toEqual(["errors", "latency"]);
    for (const s of SCENARIOS) expect(["errors", "latency"]).toContain(s.pageAlarm);
  });

  it("registers every file in the folder", () => {
    expect(SCENARIOS.map((s) => s.id).sort()).toEqual(loadScenarios(raws).map((s) => s.id).sort());
  });

  describe.each(files.map((f, i) => [f, raws[i]] as const))("%s", (file, raw) => {
    const s = parseScenario(raw);

    it("id matches the file name", () => {
      expect(`${s.id}.json`).toBe(file);
    });

    it("has an https postmortem url", () => {
      expect(s.postmortem.url.startsWith("https://")).toBe(true);
    });

    it("story is 2 to 3 sentences and intro is under 80 words", () => {
      expect(sentences(s.story)).toBeGreaterThanOrEqual(2);
      expect(sentences(s.story)).toBeLessThanOrEqual(3);
      expect(words(s.intro)).toBeLessThan(80);
    });

    it("texts have no < or >", () => {
      for (const t of [s.title, s.breaks, s.story, s.intro]) expect(t).not.toMatch(/[<>]/);
    });

    // Fault time = time to page (errors ~2 min, latency ~3 min) + about 2 min to ack and End fault
    // (owner decision 2026-11-29, docs/briefs/m8-drill-fix-3.md).
    it("maxDurationSeconds leaves time to ack after the page, and no fis chain is over PT5M", () => {
      expect(s.maxDurationSeconds).toBe(MAX_DURATION[s.id]);
      if (s.fault.kind === "fis") expect(fisTotalSeconds(s.fault.actions)).toBeLessThanOrEqual(durationSeconds("PT5M"));
    });

    it("no fis action delays 3000 ms or more", () => {
      if (s.fault.kind !== "fis") return;
      for (const a of s.fault.actions) {
        expect(Number(a.parameters.startupDelayMilliseconds ?? 0)).toBeLessThan(3000);
      }
    });

    it("fis total length equals maxDurationSeconds", () => {
      if (s.fault.kind === "fis") expect(fisTotalSeconds(s.fault.actions)).toBe(s.maxDurationSeconds);
    });
  });
});

describe("parseScenario", () => {
  const base = raws[0] as Record<string, unknown>;
  const with_ = (patch: Record<string, unknown>) => ({ ...base, ...patch });

  it("rejects a non-https url", () => {
    expect(() => parseScenario(with_({ postmortem: { company: "A", date: "2020-01-01", url: "http://x.test" } }))).toThrow(/https/);
  });

  it("rejects a fis total that differs from maxDurationSeconds", () => {
    expect(() => parseScenario(with_({ maxDurationSeconds: 601 }))).toThrow(/total length/);
  });

  it("rejects a flag rate outside 0..1", () => {
    expect(() => parseScenario(with_({ fault: { kind: "flag", mode: "db-timeout", rate: 2 } }))).toThrow(/rate/);
  });

  it("accepts a flag fault with latencyMs", () => {
    const s = parseScenario(with_({ fault: { kind: "flag", mode: "db-timeout", rate: 0.3, latencyMs: 500 } }));
    expect(s.fault).toEqual({ kind: "flag", mode: "db-timeout", rate: 0.3, latencyMs: 500 });
  });

  it("rejects duplicate action names and unknown startAfter", () => {
    const a = { name: "a", action: "x", duration: "PT1M", parameters: {} };
    expect(() => parseScenario(with_({ maxDurationSeconds: 60, fault: { kind: "fis", actions: [a, a] } }))).toThrow(/unique/);
    expect(() =>
      parseScenario(with_({ maxDurationSeconds: 60, fault: { kind: "fis", actions: [{ ...a, startAfter: ["zz"] }] } })),
    ).toThrow(/unknown action/);
  });

  it("rejects non-string parameters", () => {
    const a = { name: "a", action: "x", duration: "PT1M", parameters: { n: 1 } };
    expect(() => parseScenario(with_({ maxDurationSeconds: 60, fault: { kind: "fis", actions: [a] } }))).toThrow(/parameters/);
  });

  it("rejects a missing or empty pageAlarm", () => {
    expect(() => parseScenario(with_({ pageAlarm: "" }))).toThrow(/pageAlarm/);
    expect(() => parseScenario(with_({ pageAlarm: undefined }))).toThrow(/pageAlarm/);
  });

  it("rejects duplicate ids and order across files", () => {
    expect(() => loadScenarios([base, base])).toThrow(/unique/);
  });
});

describe("durations and chains", () => {
  it("parses ISO durations", () => {
    expect(durationSeconds("PT10M")).toBe(600);
    expect(durationSeconds("PT1H2M3S")).toBe(3723);
    expect(() => durationSeconds("10 minutes")).toThrow();
  });

  it("chains startAfter and takes the latest end", () => {
    const p = {};
    expect(
      fisTotalSeconds([
        { name: "a", action: "x", duration: "PT5M", parameters: p },
        { name: "b", action: "x", duration: "PT7M", parameters: p, startAfter: ["a"] },
        { name: "c", action: "x", duration: "PT2M", parameters: p },
      ]),
    ).toBe(720);
  });
});

describe("lookup and list reply", () => {
  it("finds a scenario by id and returns undefined for an unknown id", () => {
    expect(getScenario("the-regex")?.title).toBe("The Regex");
    expect(getScenario("nope")).toBeUndefined();
  });

  it("list reply has kind and no fault, ordered by order", () => {
    const list = listScenarios();
    expect(list.map((s) => s.order)).toEqual([...list.map((s) => s.order)].sort((a, b) => a - b));
    for (const item of list) {
      expect(item).not.toHaveProperty("fault");
      expect(item).not.toHaveProperty("pageAlarm");
      expect(item).toHaveProperty("kind");
      expect(item).toHaveProperty("maxDurationSeconds");
    }
    expect(JSON.stringify(list)).not.toContain("invocationPercentage");
  });
});

describe("the slow morning", () => {
  it("is one PT5M action with a 1500 ms delay", () => {
    const f = getScenario("the-slow-morning")!.fault;
    expect(f.kind).toBe("fis");
    if (f.kind !== "fis") return;
    expect(f.actions).toEqual([
      {
        name: "slow",
        action: "aws:lambda:invocation-add-delay",
        duration: "PT5M",
        parameters: { invocationPercentage: "100", startupDelayMilliseconds: "1500" },
      },
    ]);
  });
});
