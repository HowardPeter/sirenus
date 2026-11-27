// Feature: escalation-engine, Property 9: No phone data
// **Validates: Requirements 8.2, 9.4**
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { OpenIncidentEvent } from "../../../contracts/incident-event/v0/types";
import { recordAck } from "../../ack-api/ack";
import { createAckHandler } from "../../ack-api/handler";
import { markWaitEnded } from "../../mark-wait-ended/guard";
import { notifyCall } from "../../notify-call/handler";
import { createNotifyLightHandler } from "../../notify-light/handler";
import { asyncStore } from "../support/async-memory-store";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { containsContactData } from "../support/contact-data";
import { MemoryTable, type Item } from "../support/memory-table";
import { openIncident } from "../../engine/open.js";
import { resolveIncident } from "../../engine/resolve.js";
import { ROSTER_PARTITION, rosterEntryKey, type Tier } from "../../engine/table.js";

const KEY = "alarm-p9";
const INCIDENT_ID = "inc-p9";
const ARN = "arn:aws:states:us-east-1:000000000000:stateMachine:test";
const ENV = { TIER1_WAIT_SECONDS: "30", TIER2_WAIT_SECONDS: "45" };
const now = () => new Date("2026-01-01T01:00:00.000Z");
const noSleep = { sleep: async () => {} };

/** A generated, phone-number-like decoy: "+" and 10 to 14 digits. Never a real number. */
const decoyArb = fc
  .tuple(fc.integer({ min: 1, max: 9 }), fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 9, maxLength: 13 }))
  .map(([first, rest]) => `+${first}${rest.join("")}`);

const wordArb = fc.stringMatching(/^[A-Za-z]{3,10}$/);
const parameterNameArb = fc
  .array(wordArb, { minLength: 1, maxLength: 4 })
  .map((parts) => `/${parts.join("/")}`);

const personArb = fc.record({
  name: wordArb,
  role: wordArb,
  parameterName: parameterNameArb,
});

const scenarioArb = fc.record({
  decoy: decoyArb,
  tier1: personArb,
  tier2: personArb,
  ackTier: fc.constantFrom<1 | 2 | "none">(1, 2, "none"),
  channel: fc.constantFrom("web" as const, "phone" as const),
});

let capture: ConsoleCapture;
beforeAll(() => {
  capture = captureConsole();
});
afterAll(() => capture.restore());

/** Timestamps are not phone data; remove them before the pattern check. */
function stripTimestamps(text: string): string {
  // Also the zero-padded epoch ms of an incident `listSk`, which is time data too.
  return text.replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, " ").replace(/\b\d{16}#/g, " ");
}

function stringValues(value: unknown, out: string[] = []): string[] {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringValues(v, out);
  else if (typeof value === "object" && value !== null) for (const v of Object.values(value)) stringValues(v, out);
  return out;
}

/** Findings for a piece of text: the decoy itself, or anything that looks like a phone number. */
function leaks(label: string, text: string, decoy: string): string[] {
  const found: string[] = [];
  if (text.includes(decoy) || text.includes(decoy.slice(1))) found.push(`${label}: decoy`);
  if (containsContactData(stripTimestamps(text))) found.push(`${label}: phone-like`);
  return found;
}

describe("Feature: escalation-engine, Property 9: No phone data", () => {
  it("no item, log line, Workflow input, SFN call or API response holds phone-number-like data", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        capture.clear();
        const table = new MemoryTable();
        const store = asyncStore(table);

        // Roster: the decoy sits in extra attributes where it could leak; only the parameter name is legitimate.
        const people: ReadonlyArray<readonly [Tier, typeof s.tier1]> = [[1, s.tier1], [2, s.tier2]];
        for (const [tier, person] of people) {
          table.put({
            ...rosterEntryKey(tier),
            name: person.name,
            role: person.role,
            tier,
            phoneParameterName: person.parameterName,
            phone: s.decoy,
            phoneNumber: s.decoy,
            contact: { e164: s.decoy },
          } as Item);
        }

        const sfnCalls: string[] = [];
        const starter = {
          async startExecution(params: { stateMachineArn: string; name: string; input: string }) {
            sfnCalls.push(JSON.stringify(params));
            return {};
          },
        };
        const executions = {
          async stopExecution(arn: string) {
            sfnCalls.push(arn);
          },
        };
        const failures = {
          async sendTaskFailure(token: string, error: string, cause: string) {
            sfnCalls.push(JSON.stringify({ token, error, cause }));
          },
        };
        const tasks = {
          async sendTaskSuccess(token: string, output: string) {
            sfnCalls.push(JSON.stringify({ token, output }));
          },
        };

        // Details are now stored as received (control-room-wire-fix 2.8); the decoy stays out of them.
        const openEvent: OpenIncidentEvent = {
          schemaVersion: "0",
          eventId: "e-p9",
          action: "open",
          level: 2,
          dedupKey: KEY,
          source: { kind: "manual", ref: "r" },
          summary: "Checkout errors are high.",
          occurredAt: "2026-01-01T00:00:00.000Z",
          details: { note: "checkout 5xx" },
        };

        expect(
          await openIncident(
            { store, starter, stateMachineArn: ARN, env: ENV, now, newIncidentId: () => INCIDENT_ID },
            openEvent,
          ),
        ).toBe("created");

        const light = createNotifyLightHandler(() => ({ store, timeline: noSleep, applyEffect: async () => {} }));
        const callDeps = { store, timeline: noSleep, failures };
        const ackHandler = createAckHandler({
          recordAck: (id, channel) => recordAck({ store, tasks, now, sleep: async () => {} }, id, channel),
        });
        const guardDeps = { store, now, sleep: async () => {} };
        const responses: string[] = [];

        const ack = async () => {
          const res = (await ackHandler({
            body: JSON.stringify({ incidentId: INCIDENT_ID, channel: s.channel }),
            isBase64Encoded: false,
          } as APIGatewayProxyEventV2)) as { body: string };
          responses.push(res.body);
        };

        let acked = false;
        for (const tier of [1, 2] as const) {
          await light({ incidentId: INCIDENT_ID, level: tier === 1 ? 2 : 3 });
          await notifyCall(callDeps, { incidentId: INCIDENT_ID, tier, taskToken: `tok-${tier}` });
          if (s.ackTier === tier) {
            await ack();
            await ack(); // a repeat answers already_acked
            acked = true;
            expect(await markWaitEnded(guardDeps, { incidentId: INCIDENT_ID, tier })).toBe("acked");
            break;
          }
          await markWaitEnded(guardDeps, { incidentId: INCIDENT_ID, tier });
        }
        if (!acked) await ack(); // after unacknowledged: recorded as a tier 2 ack, or refused

        await resolveIncident(
          { store, executions, stateMachineArn: ARN, now, sleep: async () => {} },
          {
            schemaVersion: "0",
            eventId: "e-p9-resolve",
            action: "resolve",
            dedupKey: KEY,
            source: { kind: "manual", ref: "r" },
            summary: "Recovered.",
            occurredAt: "2026-01-01T00:30:00.000Z",
          },
        );

        const findings: string[] = [];

        // Items: everything except the seeded roster, which holds the decoy by construction.
        for (const item of table.scan()) {
          if (item.pk === ROSTER_PARTITION) continue;
          const { pk, sk, ...attributes } = item;
          for (const text of stringValues(attributes)) findings.push(...leaks(`item ${pk}/${sk}`, text, s.decoy));
          const json = JSON.stringify(attributes).replace(/"\w+Ms":\d+|"expiresAt":\d+/g, "");
          findings.push(...leaks(`item ${pk}/${sk} json`, json, s.decoy));
        }
        // The roster still names the parameter; the engine never wrote a number into it.
        for (const [tier, person] of people) {
          expect(table.get(rosterEntryKey(tier))?.["phoneParameterName"]).toBe(person.parameterName);
        }

        for (const line of capture.lines()) findings.push(...leaks("log", line.raw, s.decoy));
        for (const call of sfnCalls) findings.push(...leaks("sfn", call, s.decoy));
        for (const body of responses) findings.push(...leaks("ack response", body, s.decoy));

        expect(findings).toEqual([]);
        expect(sfnCalls.length).toBeGreaterThan(0);
        expect(responses.length).toBeGreaterThan(0);
        expect(capture.lines().length).toBeGreaterThan(0);
      }),
      { numRuns: 100 },
    );
  });
});
