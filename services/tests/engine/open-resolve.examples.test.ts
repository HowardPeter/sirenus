// Example tests for open and resolve through the engine (1.3, 1.4, 1.6, 6.1, 6.2, 6.3, 7.5).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { IncidentEventV0, OpenIncidentEvent, ResolveIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { readValidExamples } from "../support/contract-examples";
import { MemoryTable } from "../support/memory-table";
import { openIncident, type ExecutionStarter, type OpenDeps, type StartExecutionParams } from "../../engine/open.js";
import { executionArnFor, resolveIncident, type ExecutionStopper, type ResolveDeps } from "../../engine/resolve.js";
import { dedupLockKey, incidentKey, timelineEventKey } from "../../engine/table.js";
import { buildEventItem, type TimelineEventBody } from "../../engine/timeline.js";

const ENV = { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" };
const SM_ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const NOW = new Date("2026-11-03T09:00:00.000Z");

const examples = new Map(readValidExamples().map((e) => [e.name, e.value as IncidentEventV0]));
const example = (name: string): IncidentEventV0 => {
  const value = examples.get(name);
  if (value === undefined) throw new Error(`missing contract example ${name}`);
  return value;
};
const CW_OPEN = example("cloudwatch-open.json") as OpenIncidentEvent;
const CW_RESOLVE = example("cloudwatch-resolve.json") as ResolveIncidentEvent;
const MANUAL_MINIMAL = example("manual-open-minimal.json") as OpenIncidentEvent;
const WHISPER = example("manual-open-level-1-whisper.json") as OpenIncidentEvent;

class FakeSfn implements ExecutionStarter, ExecutionStopper {
  readonly starts: StartExecutionParams[] = [];
  readonly stops: string[] = [];
  async startExecution(params: StartExecutionParams): Promise<unknown> {
    this.starts.push(params);
    return {};
  }
  async stopExecution(arn: string): Promise<void> {
    this.stops.push(arn);
  }
}

let table: MemoryTable;
let sfn: FakeSfn;
let lights: unknown[];
let capture: ConsoleCapture;
let counter: number;

const openDeps = (): OpenDeps => ({
  store: asyncStore(table),
  starter: sfn,
  stateMachineArn: SM_ARN,
  env: ENV,
  now: () => NOW,
  newIncidentId: () => `inc-${++counter}`,
});
const resolveDeps = (): ResolveDeps => ({
  store: asyncStore(table),
  executions: sfn,
  stateMachineArn: SM_ARN,
  now: () => new Date("2026-11-03T09:30:00.000Z"),
  sleep: async () => {},
  applyLight: async (input) => {
    lights.push(input);
  },
});

beforeEach(() => {
  table = new MemoryTable();
  sfn = new FakeSfn();
  lights = [];
  counter = 0;
  capture = captureConsole();
});
afterEach(() => capture.restore());

const timeline = (id: string) => table.query(id, "E#").map((e) => ({ seq: e["seq"], type: e["type"] }));

/** Appends already-written events after `opened` and sets the incident item fields, as the Workflow would. */
function seedState(
  id: string,
  events: readonly TimelineEventBody[],
  fields: Record<string, unknown>,
  remove: readonly string[] = [],
): void {
  events.forEach((body, i) => table.put(buildEventItem(id, i + 2, body, NOW)));
  table.update({ key: incidentKey(id), set: { seqCounter: events.length + 1, ...fields }, remove });
}

const call = (tier: 1 | 2): TimelineEventBody => ({
  type: "call_requested",
  tier,
  name: `On-call ${tier}`,
  role: tier === 1 ? "primary" : "secondary",
});
const ACK = { tier: 1, name: "On-call 1", role: "primary", channel: "phone" } as const;

describe("open examples", () => {
  it("ignores the level 1 example: no incident, no execution, no write (1.4)", async () => {
    await expect(openIncident(openDeps(), WHISPER)).resolves.toBe("level1_ignored");
    expect(table.writes).toBe(0);
    expect(table.scan()).toHaveLength(0);
    expect(sfn.starts).toHaveLength(0);
  });

  it.each([
    ["cloudwatch-open.json", CW_OPEN],
    ["manual-open-minimal.json", MANUAL_MINIMAL],
  ])("opens one incident for %s with the stored fields (1.3, 1.6)", async (_name, event) => {
    await expect(openIncident(openDeps(), event)).resolves.toBe("created");
    expect(table.get(incidentKey("inc-1"))).toEqual({
      ...incidentKey("inc-1"),
      status: "open",
      level: 2,
      tierStage: "tier1",
      seqCounter: 1,
      started: true,
      eventId: event.eventId,
      dedupKey: event.dedupKey,
      occurredAt: event.occurredAt,
      summary: event.summary,
      source: event.source,
      ...(event.details !== undefined && { details: event.details }),
      listPk: "INCIDENT",
      listSk: `${String(Date.parse(event.occurredAt)).padStart(16, "0")}#inc-1`,
    });
    expect(timeline("inc-1")).toEqual([{ seq: 1, type: "opened" }]);
    expect(table.get(timelineEventKey("inc-1", 1))).toMatchObject({ sourceOccurredAt: event.occurredAt });
    expect(sfn.starts).toHaveLength(1);
    expect(sfn.starts[0]?.name).toBe("inc-1");
  });

  it("takes the resolve example as none_open when nothing is open", async () => {
    await expect(resolveIncident(resolveDeps(), CW_RESOLVE)).resolves.toEqual({ outcome: "none_open" });
    expect(table.query("inc-1")).toHaveLength(0);
    expect(sfn.stops).toHaveLength(0);
  });
});

describe("resolve from each state", () => {
  const cases: ReadonlyArray<{
    name: string;
    events: TimelineEventBody[];
    fields: Record<string, unknown>;
    remove?: string[];
    before: string[];
  }> = [
    {
      name: "tier 1 wait",
      events: [{ type: "light_set", lightLevel: 2 }, call(1)],
      fields: { waitToken: "tok-1" },
      before: ["opened", "light_set", "call_requested"],
    },
    {
      name: "tier 2 wait",
      events: [
        { type: "light_set", lightLevel: 2 },
        call(1),
        { type: "escalated", tier: 1 },
        { type: "light_set", lightLevel: 3 },
        call(2),
      ],
      fields: { level: 3, tierStage: "tier2", waitToken: "tok-2" },
      before: ["opened", "light_set", "call_requested", "escalated", "light_set", "call_requested"],
    },
    {
      name: "acked",
      events: [{ type: "light_set", lightLevel: 2 }, call(1), { type: "acked", ...ACK }],
      fields: { ack: ACK },
      remove: ["waitToken"],
      before: ["opened", "light_set", "call_requested", "acked"],
    },
    {
      name: "unacknowledged",
      events: [
        { type: "light_set", lightLevel: 2 },
        call(1),
        { type: "escalated", tier: 1 },
        { type: "light_set", lightLevel: 3 },
        call(2),
        { type: "unacknowledged", tier: 2 },
      ],
      fields: { level: 3, tierStage: "exhausted" },
      remove: ["waitToken"],
      before: ["opened", "light_set", "call_requested", "escalated", "light_set", "call_requested", "unacknowledged"],
    },
  ];

  it.each(cases)("closes from $name with light_set 0 then closed last (6.1, 6.2, 7.5)", async (c) => {
    await openIncident(openDeps(), CW_OPEN);
    seedState("inc-1", c.events, c.fields, c.remove);
    const lastBefore = c.events.length + 1;
    expect(timeline("inc-1").map((e) => e.type)).toEqual(c.before);

    await expect(resolveIncident(resolveDeps(), CW_RESOLVE)).resolves.toEqual({
      outcome: "closed",
      incidentId: "inc-1",
    });

    const events = table.query("inc-1", "E#");
    expect(events.map((e) => e["seq"])).toEqual(Array.from({ length: lastBefore + 2 }, (_, i) => i + 1));
    const [lightSet, closed] = events.slice(-2);
    expect(lightSet).toMatchObject({ seq: lastBefore + 1, type: "light_set", lightLevel: 0 });
    expect(closed).toMatchObject({
      seq: lastBefore + 2,
      type: "closed",
      sourceOccurredAt: CW_RESOLVE.occurredAt,
    });
    // Nothing the Workflow could add comes after the terminal event (6.2, 6.3).
    expect(events.slice(lastBefore).map((e) => e["type"])).toEqual(["light_set", "closed"]);
    expect(table.get(incidentKey("inc-1"))).toMatchObject({
      status: "closed",
      level: 0,
      seqCounter: lastBefore + 2,
    });
    expect(table.get(incidentKey("inc-1"))).not.toHaveProperty("waitToken");
    expect(table.get(dedupLockKey(CW_OPEN.dedupKey))).not.toHaveProperty("openIncidentId");
    expect(lights).toEqual([{ incidentId: "inc-1", lightLevel: 0 }]);
    expect(sfn.stops).toEqual([executionArnFor(SM_ARN, "inc-1")]);
  });

  it("writes nothing more when the same resolve is repeated (6.5)", async () => {
    await openIncident(openDeps(), CW_OPEN);
    await resolveIncident(resolveDeps(), CW_RESOLVE);
    const before = table.query("inc-1");
    await expect(resolveIncident(resolveDeps(), CW_RESOLVE)).resolves.toEqual({ outcome: "none_open" });
    expect(table.query("inc-1")).toEqual(before);
    expect(timeline("inc-1")).toEqual([
      { seq: 1, type: "opened" },
      { seq: 2, type: "light_set" },
      { seq: 3, type: "closed" },
    ]);
  });
});
