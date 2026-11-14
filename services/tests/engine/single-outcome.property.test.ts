// Feature: escalation-engine, Property 5: Single outcome
// **Validates: Requirements 5.5, 5.6, 5.7, 6.1, 6.2, 6.3, 6.5, 7.5**
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ResolveIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { recordAck, type AckResult } from "../../ack-api/ack";
import { markWaitEnded, type WaitEndedResult } from "../../mark-wait-ended/guard";
import { notifyCall } from "../../notify-call/handler";
import { createNotifyLightHandler } from "../../notify-light/handler";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { MemoryTable, type Item } from "../support/memory-table";
import { resolveIncident, type ResolveOutcome } from "../../engine/resolve.js";
import { dedupLockKey, incidentKey, rosterEntryKey, timelineEventKey } from "../../engine/table.js";

const ID = "inc-p5";
const KEY = "alarm-p5";
const SM_ARN = "arn:aws:states:us-east-1:111111111111:stateMachine:sirenus-dev-escalation";
const OPENED_MS = Date.parse("2026-01-01T00:00:00Z");
const now = () => new Date("2026-01-01T00:10:00.000Z");
const sleep = async () => {};
const opts = { now, sleep, maxAttempts: 60 };

let capture: ConsoleCapture;
beforeAll(() => {
  capture = captureConsole();
});
afterAll(() => capture.restore());

/** Yields to the other actors `n` times, which is what shifts the interleaving. */
async function tick(n: number): Promise<void> {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

const delay = fc.integer({ min: 0, max: 40 });
const channel = fc.constantFrom("web" as const, "phone" as const);

const scenarioArb = fc.record({
  acks: fc.array(fc.record({ delay, channel }), { maxLength: 3 }),
  /** The Workflow: tier 1 wait end, then (if escalated) light 3 + call 2, then tier 2 wait end. */
  waitDelay: delay,
  tier2Delay: delay,
  retryWaitEnd: fc.boolean(),
  resolves: fc.array(delay, { maxLength: 2 }),
  conflicts: fc.integer({ min: 0, max: 4 }),
  conflictAt: fc.integer({ min: 0, max: 30 }),
});

function resolveEvent(n: number): ResolveIncidentEvent {
  return {
    schemaVersion: "0",
    eventId: `r-${n}`,
    action: "resolve",
    dedupKey: KEY,
    source: { kind: "manual", ref: "x" },
    summary: "ok",
    occurredAt: "2026-01-01T00:05:00Z",
  };
}

function seed(table: MemoryTable): void {
  table.put({
    ...incidentKey(ID),
    status: "open",
    level: 2,
    tierStage: "tier1",
    seqCounter: 3,
    started: true,
    waitToken: "tok-1",
    dedupKey: KEY,
  });
  table.put({ ...dedupLockKey(KEY), openIncidentId: ID, openOccurredAtMs: OPENED_MS, latestIncidentId: ID });
  const types = ["opened", "light_set", "call_requested"];
  types.forEach((type, i) => table.put({ ...timelineEventKey(ID, i + 1), incidentId: ID, seq: i + 1, type, at: "t0" }));
  table.put({ ...rosterEntryKey(1), name: "Ada", role: "primary", tier: 1, phoneParameterName: "/p/1" });
  table.put({ ...rosterEntryKey(2), name: "Bo", role: "secondary", tier: 2, phoneParameterName: "/p/2" });
}

describe("Feature: escalation-engine, Property 5: Single outcome", () => {
  it("records one outcome per wait and ends a resolved incident with light_set 0 then closed", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        const table = new MemoryTable();
        seed(table);
        const store = asyncStore(table);
        const released: string[] = [];
        const failures: string[] = [];
        const light = createNotifyLightHandler(() => ({
          store,
          timeline: opts,
          applyEffect: async () => {},
        }));
        const ackResults: AckResult[] = [];
        const waitResults: { tier: 1 | 2; result: WaitEndedResult }[] = [];
        const resolveResults: ResolveOutcome[] = [];

        const ackActors = s.acks.map(async (a) => {
          await tick(a.delay);
          ackResults.push(
            await recordAck(
              { store, tasks: { sendTaskSuccess: async (t) => void released.push(t) }, ...opts },
              ID,
              a.channel,
            ),
          );
        });
        const waitEnd = async (tier: 1 | 2) => {
          const result = await markWaitEnded({ store, ...opts }, { incidentId: ID, tier });
          waitResults.push({ tier, result });
          return result;
        };
        const workflow = (async () => {
          await tick(s.waitDelay);
          const first = s.retryWaitEnd ? (await Promise.all([waitEnd(1), waitEnd(1)]))[0] : await waitEnd(1);
          if (first !== "escalate") return;
          await Promise.all([
            light({ incidentId: ID, level: 3 }),
            notifyCall(
              {
                store,
                timeline: opts,
                failures: { sendTaskFailure: async (_t, e) => void failures.push(e) },
              },
              { incidentId: ID, tier: 2, taskToken: "tok-2" },
            ),
          ]);
          await tick(s.tier2Delay);
          await waitEnd(2);
        })();
        const resolveActors = s.resolves.map(async (d, n) => {
          await tick(d);
          resolveResults.push(
            await resolveIncident(
              {
                store,
                executions: { stopExecution: async () => {} },
                stateMachineArn: SM_ARN,
                applyLight: async () => {},
                ...opts,
              },
              resolveEvent(n),
            ),
          );
        });

        if (s.conflicts > 0) {
          let calls = 0;
          table.setConflictRule(() => calls++ >= s.conflictAt && calls <= s.conflictAt + s.conflicts);
        }
        const settled = await Promise.allSettled([...ackActors, workflow, ...resolveActors]);
        table.clearInjection();
        expect(settled.filter((x) => x.status === "rejected")).toEqual([]);

        const events = table.query(ID, "E#");
        const types = events.map((e) => e["type"]);
        const count = (type: string, pred: (e: Item) => boolean = () => true) =>
          events.filter((e) => e["type"] === type && pred(e)).length;
        const seqOf = (type: string) => events.find((e) => e["type"] === type)?.["seq"] as number | undefined;
        const incident = table.get(incidentKey(ID))!;

        // 7.5 style: gapless, in order, counter agrees.
        expect(events.map((e) => e["seq"])).toEqual(events.map((_, i) => i + 1));
        expect(incident["seqCounter"]).toBe(events.length);

        // One outcome per wait.
        expect(count("acked")).toBeLessThanOrEqual(1);
        expect(count("escalated")).toBeLessThanOrEqual(1);
        expect(count("unacknowledged")).toBeLessThanOrEqual(1);
        expect(count("closed")).toBeLessThanOrEqual(1);
        expect(count("call_requested")).toBeLessThanOrEqual(2);
        expect(ackResults.filter((r) => r.result === "acked").length).toBe(count("acked"));
        // The call step refuses a closed incident with the named error and nothing else (6.2).
        expect(failures.every((f) => f === "IncidentNotOpen")).toBe(true);
        if (s.resolves.length === 0) expect(failures).toEqual([]);

        const ack = events.find((e) => e["type"] === "acked");
        const escalatedSeq = seqOf("escalated");
        const unackSeq = seqOf("unacknowledged");
        if (ack?.["tier"] === 1) {
          // Tier 1 ack wins its wait: no escalation, no second call, no unacknowledged.
          expect(escalatedSeq).toBeUndefined();
          expect(unackSeq).toBeUndefined();
          expect(count("call_requested", (e) => e["tier"] === 2)).toBe(0);
        }
        if (ack?.["tier"] === 2) {
          // Tier 2 ack is only possible after escalation.
          expect(escalatedSeq).toBeDefined();
          expect(ack["seq"] as number).toBeGreaterThan(escalatedSeq!);
        }
        if (ack !== undefined && unackSeq !== undefined) {
          // An ack after `unacknowledged` is recorded once (5.7); an ack before it blocks the event.
          expect(ack["seq"] as number).toBeGreaterThan(unackSeq);
        }
        // A wait is released at most once, and never for an ack after unacknowledged.
        const lateAck = ack !== undefined && unackSeq !== undefined;
        expect(released).toHaveLength(ack === undefined || lateAck ? 0 : 1);
        for (const w of waitResults) {
          if (w.result === "escalate") expect(w.tier === 1 ? escalatedSeq : unackSeq).toBeDefined();
          if (w.result === "acked") expect(ack).toBeDefined();
        }

        if (s.resolves.length === 0) {
          expect(incident["status"]).toBe("open");
          expect(count("closed")).toBe(0);
          return;
        }

        // Resolved: exactly one close, light_set 0 then closed are the last two events (6.1, 6.3, 6.5).
        expect(resolveResults.filter((r) => r.outcome === "closed")).toHaveLength(1);
        expect(resolveResults.filter((r) => r.outcome === "none_open")).toHaveLength(s.resolves.length - 1);
        expect(incident["status"]).toBe("closed");
        expect(incident["level"]).toBe(0);
        expect(types.slice(-2)).toEqual(["light_set", "closed"]);
        expect(events.at(-2)).toMatchObject({ type: "light_set", lightLevel: 0 });
        expect(count("light_set", (e) => e["lightLevel"] === 0)).toBe(1);
        // Nothing the engine writes lands after the close (6.2).
        const closedSeq = seqOf("closed")!;
        for (const type of ["call_requested", "escalated", "unacknowledged", "acked"]) {
          for (const e of events.filter((x) => x["type"] === type)) expect(e["seq"] as number).toBeLessThan(closedSeq);
        }
        expect(table.get(dedupLockKey(KEY))?.["openIncidentId"]).toBeUndefined();
      }),
      { numRuns: 300 },
    );
  });
});
