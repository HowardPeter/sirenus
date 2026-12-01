import type { APIGatewayProxyEventV2 } from "aws-lambda";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createAudioHandler, type AudioStore, type Synthesizer } from "../../src/operator-audio.js";
import { buildScript, type ScriptLevel } from "../../../services/shared/operator-script.js";

// Feature: virtual-phone, Property 15: One Polly call per Incident and Tier; elapsed seconds from the
// `call_requested` time; no SSM roster or phone number read.
// Validates: Requirements 9.1, 9.5

const RUNS = 100;
const VOICE = JSON.stringify({ voiceId: "Matthew", engine: "neural" });
const PHONE = "+84901234567";

type Item = Record<string, unknown>;
type Tier = 1 | 2;

function req(incidentId: string, tier: Tier): APIGatewayProxyEventV2 {
  return {
    rawPath: `/v0/web/operator-audio/${encodeURIComponent(incidentId)}/${tier}`,
    requestContext: { http: { method: "GET" } },
  } as unknown as APIGatewayProxyEventV2;
}

function result(r: unknown): { statusCode: number; body?: string } {
  return r as never;
}

const T0 = Date.parse("2026-11-20T10:00:00.000Z");

const scenarioArb = fc.record({
  id: fc.stringMatching(/^[A-Za-z0-9_-]{1,20}$/),
  tier: fc.constantFrom<Tier>(1, 2),
  name: fc.stringMatching(/^[A-Za-z]{1,12}$/),
  summary: fc.string({ minLength: 1, maxLength: 60 }),
  level: fc.constantFrom<ScriptLevel>(0, 1, 2, 3),
  // Whole seconds from `occurredAt` to the `call_requested` time, up to 3 hours.
  elapsed: fc.integer({ min: 0, max: 10_800 }),
  repeats: fc.integer({ min: 2, max: 5 }),
  bytes: fc.uint8Array({ minLength: 1, maxLength: 64 }),
});

describe("Feature: virtual-phone, Property 15", () => {
  it("calls Polly once per Incident and Tier, builds the script from the event time, and reads no roster or phone number", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async (s) => {
        const incident: Item = {
          status: "open",
          summary: s.summary,
          level: s.level,
          occurredAt: new Date(T0).toISOString(),
          phone: PHONE,
        };
        const events: Item[] = [
          { type: "call_requested", tier: s.tier, name: s.name, at: new Date(T0 + s.elapsed * 1000).toISOString(), phone: PHONE },
        ];

        const reads: string[] = [];
        const store: AudioStore = {
          getIncident: async (id) => (reads.push("getIncident"), id === s.id ? incident : undefined),
          listTimeline: async (id) => (reads.push("listTimeline"), id === s.id ? events : []),
        };
        const scripts: string[] = [];
        const synth: Synthesizer = {
          synthesize: async (ssml) => {
            scripts.push(ssml);
            return s.bytes;
          },
        };
        let voiceReads = 0;
        const handler = createAudioHandler({
          store,
          synth,
          voiceConfig: async () => (voiceReads++, VOICE),
        });

        const replies: string[] = [];
        for (let i = 0; i < s.repeats; i++) {
          const r = result(await handler.handle(req(s.id, s.tier)));
          expect(r.statusCode).toBe(200);
          replies.push(JSON.stringify(r));
        }

        // 9.5: one Polly call, equal replies.
        expect(scripts).toHaveLength(1);
        expect(new Set(replies).size).toBe(1);
        expect(voiceReads).toBe(1);

        // 9.1: script from the call time, Incident level and summary; elapsed = call time minus occurredAt.
        expect(scripts[0]).toBe(
          buildScript({ level: s.level, summary: s.summary, elapsedSeconds: s.elapsed, tier: s.tier, onCallName: s.name }),
        );

        // No roster or phone number: only the two read-only store calls, and no number in the script.
        expect(new Set(reads)).toEqual(new Set(["getIncident", "listTimeline"]));
        expect(scripts[0]).not.toContain(PHONE);
        expect(scripts[0]).not.toContain(PHONE.slice(1));
      }),
      { numRuns: RUNS },
    );
  });

  it("keeps separate cache entries for different Tiers of one Incident", async () => {
    await fc.assert(
      fc.asyncProperty(fc.stringMatching(/^[A-Za-z0-9_-]{1,20}$/), async (id) => {
        const incident: Item = { status: "open", summary: "s", level: 2, occurredAt: new Date(T0).toISOString() };
        const at = new Date(T0 + 30_000).toISOString();
        const events: Item[] = [
          { type: "call_requested", tier: 1, name: "Ann", at },
          { type: "call_requested", tier: 2, name: "Bob", at },
        ];
        let calls = 0;
        const handler = createAudioHandler({
          store: { getIncident: async () => incident, listTimeline: async () => events },
          synth: { synthesize: async () => (calls++, new Uint8Array([calls])) },
          voiceConfig: async () => VOICE,
        });
        await handler.handle(req(id, 1));
        await handler.handle(req(id, 2));
        await handler.handle(req(id, 1));
        await handler.handle(req(id, 2));
        expect(calls).toBe(2);
      }),
      { numRuns: RUNS },
    );
  });
});
