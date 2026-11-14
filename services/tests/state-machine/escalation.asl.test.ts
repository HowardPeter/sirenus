// Structural checks on the ASL (requirements 4.1 to 4.4, 4.8). Behaviour is covered by the TestState tests.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

interface State {
  Type: string;
  Next?: string;
  Default?: string;
  Choices?: { Next: string }[];
  Catch?: { ErrorEquals: string[]; Next: string }[];
  Branches?: { StartAt: string; States: Record<string, State> }[];
  Resource?: string;
  TimeoutSecondsPath?: string;
}
interface Machine {
  StartAt: string;
  States: Record<string, State>;
}

const raw = readFileSync(new URL("../../state-machine/escalation.asl.json", import.meta.url), "utf8");
const machine = JSON.parse(raw) as Machine;

function targets(s: State): string[] {
  return [s.Next, s.Default, ...(s.Choices ?? []).map((c) => c.Next), ...(s.Catch ?? []).map((c) => c.Next)].filter(
    (t): t is string => t !== undefined,
  );
}

function unreachable(m: Machine): string[] {
  const seen = new Set<string>();
  const walk = (name: string) => {
    if (seen.has(name)) return;
    seen.add(name);
    targets(m.States[name]!).forEach(walk);
  };
  walk(m.StartAt);
  return Object.keys(m.States).filter((n) => !seen.has(n));
}

describe("escalation ASL", () => {
  it("is valid JSON with every target defined and every state reachable", () => {
    for (const s of Object.values(machine.States)) for (const t of targets(s)) expect(machine.States[t]).toBeDefined();
    expect(unreachable(machine)).toEqual([]);
    for (const s of Object.values(machine.States)) {
      for (const b of s.Branches ?? []) {
        expect(unreachable({ StartAt: b.StartAt, States: b.States })).toEqual([]);
      }
    }
  });

  it("uses exactly the three documented placeholders", () => {
    const found = new Set(raw.match(/\$\{[A-Za-z0-9]+\}/g));
    expect(found).toEqual(
      new Set(["${NotifyLightFunctionArn}", "${NotifyCallFunctionArn}", "${MarkWaitEndedFunctionArn}"]),
    );
  });

  it("has two tiers as Parallel states and no tier 3", () => {
    const parallels = Object.entries(machine.States).filter(([, s]) => s.Type === "Parallel");
    expect(parallels.map(([n]) => n)).toEqual(["Tier1", "Tier2"]);
    expect(Object.keys(machine.States).some((n) => /tier3/i.test(n))).toBe(false);
    expect(raw).not.toMatch(/"tier":\s*3/);
  });

  it("catches call-branch failures inside the branch and Parallel failures into the guard", () => {
    for (const [name, guard] of [
      ["Tier1", "Tier1WaitEnded"],
      ["Tier2", "Tier2WaitEnded"],
    ] as const) {
      const p = machine.States[name]!;
      expect(p.Catch?.[0]?.Next).toBe(guard);
      expect(p.Next).toBe(guard);
      const call = p.Branches!.flatMap((b) => Object.values(b.States)).filter((s) => s.Resource?.endsWith("waitForTaskToken"));
      expect(call).toHaveLength(1);
      expect(call[0]!.Catch?.[0]?.ErrorEquals).toContain("States.ALL");
      expect(call[0]!.TimeoutSecondsPath).toMatch(/^\$\.tier[12]WaitSeconds$/);
    }
  });

  it("catches light-branch failures inside the branch so they never shorten the ack wait", () => {
    for (const n of [1, 2]) {
      const branch = machine.States[`Tier${n}`]!.Branches!.find((b) => b.StartAt === `Tier${n}Light`)!;
      const light = branch.States[`Tier${n}Light`]!;
      expect(light.Catch?.[0]?.ErrorEquals).toContain("States.ALL");
      const next = light.Catch?.[0]?.Next as string;
      expect(branch.States[next]).toMatchObject({ Type: "Pass", End: true });
    }
  });
  it("ends after the tier 2 guard and escalates only from the tier 1 guard", () => {
    expect(machine.States["Tier2WaitEnded"]!.Next).toBe("Done");
    expect(machine.States["Tier1Outcome"]!.Choices!.map((c) => c.Next)).toEqual(["Tier2"]);
    expect(machine.States["Tier1Outcome"]!.Default).toBe("Done");
  });
});
