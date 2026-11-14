// Feature: escalation-engine, Property 6: Branch timelines
// **Validates: Requirements 1.3, 4.2, 4.4, 4.5, 4.8, 8.4**
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { recordAck } from "../../ack-api/ack";
import { markWaitEnded } from "../../mark-wait-ended/guard";
import { notifyCall, type NotifyCallResult } from "../../notify-call/handler";
import { createNotifyLightHandler } from "../../notify-light/handler";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable } from "../support/memory-table";
import { openIncident, type ExecutionStarter } from "../../engine/open.js";
import { incidentKey, rosterEntryKey, type Tier } from "../../engine/table.js";

const KEY = "alarm-p6";
const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const ENV = { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" };
const now = () => new Date("2026-01-01T01:00:00.000Z");
const noSleep = { sleep: async () => {} };

type AckTier = 1 | 2 | "none";

const scenarioArb = fc.record({
  ackTier: fc.constantFrom<AckTier>(1, 2, "none"),
  channel: fc.constantFrom("web" as const, "phone" as const),
  roster1: fc.boolean(),
  roster2: fc.boolean(),
  /** Per tier: run the call step before the light step (they are parallel, no fixed order, 4.2). */
  callFirst1: fc.boolean(),
  callFirst2: fc.boolean(),
  /** After an ack the late timeout still reaches the guard; it must not escalate. */
  lateGuardAfterAck: fc.boolean(),
});

const openEvent: OpenIncidentEvent = {
  schemaVersion: "0",
  eventId: "e-1",
  action: "open",
  level: 2,
  dedupKey: KEY,
  source: { kind: "manual", ref: "r" },
  summary: "Checkout errors are high.",
  occurredAt: "2026-01-01T00:00:00.000Z",
};

let capture: ConsoleCapture;
beforeAll(() => {
  capture = captureConsole();
});
afterAll(() => capture.restore());

describe("Feature: escalation-engine, Property 6: Branch timelines", () => {
  it("timeline types follow the branch and the level never decreases", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        const table = new MemoryTable();
        const store = asyncStore(table);
        const starter: ExecutionStarter = { async startExecution() { return {}; } };
        for (const [tier, present] of [[1, s.roster1], [2, s.roster2]] as const) {
          if (present) {
            table.put({
              ...rosterEntryKey(tier),
              name: `Name${tier}`,
              role: tier === 1 ? "primary" : "secondary",
              tier,
              phoneParameterName: `/sirenus/dev/oncall/tier${tier}`,
            });
          }
        }
        const incidentId = "inc-p6";
        expect(
          await openIncident(
            { store, starter, stateMachineArn: ARN, env: ENV, now, newIncidentId: () => incidentId },
            openEvent,
          ),
        ).toBe("created");

        const light = createNotifyLightHandler(() => ({ store, timeline: noSleep, applyEffect: async () => {} }));
        const failures: string[] = [];
        const deps = {
          store,
          timeline: noSleep,
          failures: { async sendTaskFailure(_t: string, error: string) { failures.push(error); } },
        };
        const released: string[] = [];
        const ackDeps = {
          store,
          now,
          sleep: async () => {},
          tasks: { async sendTaskSuccess(token: string) { released.push(token); } },
        };
        const guardDeps = { store, now, sleep: async () => {} };

        let lastLevel = 0;
        const checkLevel = () => {
          const lvl = table.get(incidentKey(incidentId))?.["level"];
          expect(typeof lvl).toBe("number");
          expect(lvl as number).toBeGreaterThanOrEqual(lastLevel);
          lastLevel = lvl as number;
        };
        checkLevel();

        // One tier of the Workflow: parallel light + call, then ack or wait end.
        const runTier = async (tier: Tier, callFirst: boolean, present: boolean): Promise<"acked" | "escalate"> => {
          const lightStep = () => light({ incidentId, level: tier === 1 ? 2 : 3 });
          let call: NotifyCallResult | undefined;
          const callStep = async () => {
            call = await notifyCall(deps, { incidentId, tier, taskToken: `tok-${tier}` });
          };
          if (callFirst) {
            await callStep();
            await lightStep();
          } else {
            await lightStep();
            await callStep();
          }
          checkLevel();
          // 8.4: a missing roster entry fails the wait with a named error and writes no call_requested.
          expect(call?.status).toBe(present ? "requested" : "failed");
          if (!present) expect(failures.at(-1)).toBe("NoRosterEntry");

          if (present && s.ackTier === tier) {
            const res = await recordAck(ackDeps, incidentId, s.channel);
            expect(res).toEqual({ result: "acked", tier, channel: s.channel });
            checkLevel();
            if (s.lateGuardAfterAck) expect(await markWaitEnded(guardDeps, { incidentId, tier })).toBe("acked");
            return "acked";
          }
          expect(await markWaitEnded(guardDeps, { incidentId, tier })).toBe("escalate");
          checkLevel();
          return "escalate";
        };

        // Expected shape per tier: [light, call?] in any order, then the tier outcome.
        const expected: string[][] = [["opened"]];
        const r1 = await runTier(1, s.callFirst1, s.roster1);
        expected.push(s.roster1 ? ["call_requested:1", "light_set:2"] : ["light_set:2"]);
        if (r1 === "acked") {
          expected.push(["acked:1"]);
        } else {
          expected.push(["escalated:1"]);
          const r2 = await runTier(2, s.callFirst2, s.roster2);
          expected.push(s.roster2 ? ["call_requested:2", "light_set:3"] : ["light_set:3"]);
          expected.push(r2 === "acked" ? ["acked:2"] : ["unacknowledged:2"]);
        }

        const timeline = table.query(incidentId, "E#") as Array<Record<string, unknown>>;
        const label = (e: Record<string, unknown>) => {
          const t = e["type"] as string;
          if (t === "light_set") return `light_set:${e["lightLevel"]}`;
          return e["tier"] === undefined ? t : `${t}:${e["tier"]}`;
        };
        const labels = timeline.map(label);

        // Types follow the branch: groups in order, members in any order.
        let at = 0;
        for (const group of expected) {
          expect(labels.slice(at, at + group.length).sort()).toEqual([...group].sort());
          at += group.length;
        }
        expect(labels).toHaveLength(at); // nothing else, so no tier 3 and no loop (4.8)

        // Gapless sequence from 1.
        expect(timeline.map((e) => e["seq"])).toEqual(timeline.map((_, i) => i + 1));

        // No tier 3 anywhere; no call after an ack (4.5).
        for (const e of timeline) {
          if ("tier" in e) expect([1, 2]).toContain(e["tier"]);
        }
        const ackIdx = labels.findIndex((l) => l.startsWith("acked"));
        if (ackIdx >= 0) {
          expect(labels.slice(ackIdx).some((l) => l.startsWith("call_requested"))).toBe(false);
          expect(labels.slice(ackIdx).some((l) => l.startsWith("escalated") || l.startsWith("unacknowledged"))).toBe(false);
        }

        // Timeline light levels never decrease, and the stored level ends at 2 or 3.
        const levels = timeline.filter((e) => e["type"] === "light_set").map((e) => e["lightLevel"] as number);
        expect(levels).toEqual([...levels].sort((a, b) => a - b));
        expect(lastLevel).toBe(r1 === "acked" ? 2 : 3);

        // A live wait was released only for a recorded ack.
        expect(released).toHaveLength(ackIdx >= 0 ? 1 : 0);
      }),
      { numRuns: 200 },
    );
  });
});
