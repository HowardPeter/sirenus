import type { APIGatewayProxyEventV2 } from "aws-lambda";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createAudioHandler, type AudioStore, type Synthesizer } from "../../src/operator-audio.js";

// Feature: virtual-phone, Property 14: Status and body per Incident state.
// Validates: Requirements 9.1, 9.2, 9.3, 9.4

const RUNS = 100;
const VOICE = JSON.stringify({ voiceId: "Matthew", engine: "neural" });
const PHONE = "+84901234567";
const ENDINGS = ["acked", "escalated", "unacknowledged", "closed"] as const;

type Item = Record<string, unknown>;
type Tier = 1 | 2;

function req(incidentId: string, tier: string): APIGatewayProxyEventV2 {
  return {
    rawPath: `/v0/web/operator-audio/${encodeURIComponent(incidentId)}/${tier}`,
    requestContext: { http: { method: "GET" } },
  } as unknown as APIGatewayProxyEventV2;
}

function result(r: unknown): { statusCode: number; headers?: Record<string, string>; body?: string; isBase64Encoded?: boolean } {
  return r as never;
}

interface Scenario {
  id: string;
  tier: Tier;
  incident: Item | undefined;
  events: Item[];
  voiceConfig: string | undefined;
  pollyFails: boolean;
  expected: 200 | 404 | 409 | 502;
}

const idArb = fc.stringMatching(/^[A-Za-z0-9_-]{1,20}$/);
const tierArb = fc.constantFrom<Tier>(1, 2);
const nameArb = fc.stringMatching(/^[A-Za-z]{1,12}$/);
const bytesArb = fc.uint8Array({ minLength: 1, maxLength: 64 });

function call(tier: Tier, name: string): Item {
  return { type: "call_requested", tier, name, at: "2026-11-20T10:00:30.000Z", phone: PHONE };
}

function open(id: string): Item {
  return { status: "open", summary: "Checkout errors", occurredAt: "2026-11-20T10:00:00.000Z", level: 2, id, phone: PHONE };
}

const scenarioArb: fc.Arbitrary<Scenario> = fc.oneof(
  // unknown incident -> 404
  fc.record({ id: idArb, tier: tierArb }).map(
    ({ id, tier }): Scenario => ({ id, tier, incident: undefined, events: [], voiceConfig: VOICE, pollyFails: false, expected: 404 }),
  ),
  // closed incident -> 409
  fc.record({ id: idArb, tier: tierArb, name: nameArb, status: fc.constantFrom("closed", "unacknowledged", "acked") }).map(
    ({ id, tier, name, status }): Scenario => ({
      id,
      tier,
      incident: { ...open(id), status },
      events: [call(tier, name)],
      voiceConfig: VOICE,
      pollyFails: false,
      expected: 409,
    }),
  ),
  // open, no call for the tier (none yet, other tier only, or ended) -> 409
  fc.record({ id: idArb, tier: tierArb, name: nameArb, kind: fc.constantFrom("none", "other", "ended"), end: fc.constantFrom(...ENDINGS) }).map(
    ({ id, tier, name, kind, end }): Scenario => {
      const other: Tier = tier === 1 ? 2 : 1;
      const events: Item[] =
        kind === "none" ? [] : kind === "other" ? [call(other, name)] : [call(tier, name), { type: end }];
      return { id, tier, incident: open(id), events, voiceConfig: VOICE, pollyFails: false, expected: 409 };
    },
  ),
  // open with a current call, Polly or Voice_Config failing -> 502
  fc.record({ id: idArb, tier: tierArb, name: nameArb, cause: fc.constantFrom("polly", "voice-missing", "voice-bad") }).map(
    ({ id, tier, name, cause }): Scenario => ({
      id,
      tier,
      incident: open(id),
      events: [call(tier, name)],
      voiceConfig: cause === "voice-missing" ? undefined : cause === "voice-bad" ? "{\"voiceId\":\"\"}" : VOICE,
      pollyFails: cause === "polly",
      expected: 502,
    }),
  ),
  // open with a current call -> 200
  fc.record({ id: idArb, tier: tierArb, name: nameArb, earlier: fc.boolean() }).map(
    ({ id, tier, name, earlier }): Scenario => ({
      id,
      tier,
      incident: open(id),
      // A call ended earlier by escalation, followed by a new call of the same tier, is current.
      events: earlier ? [call(tier, name), { type: "escalated" }, call(tier, name)] : [call(tier, name)],
      voiceConfig: VOICE,
      pollyFails: false,
      expected: 200,
    }),
  ),
);

function build(s: Scenario, audio: Uint8Array) {
  const store: AudioStore = {
    getIncident: async (id) => (id === s.id ? s.incident : undefined),
    listTimeline: async (id) => (id === s.id ? s.events : []),
  };
  const synth: Synthesizer = {
    synthesize: async () => {
      if (s.pollyFails) throw new Error("polly down");
      return audio;
    },
  };
  return createAudioHandler({ store, synth, voiceConfig: async () => s.voiceConfig });
}

describe("Feature: virtual-phone, Property 14", () => {
  it("answers the status for each Incident state, and a 200 holds base64 audio/mpeg without a phone number", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, bytesArb, async (s, audio) => {
        const r = result(await build(s, audio).handle(req(s.id, String(s.tier))));
        expect(r.statusCode).toBe(s.expected);
        if (s.expected === 200) {
          expect(r.headers?.["Content-Type"]).toBe("audio/mpeg");
          expect(r.isBase64Encoded).toBe(true);
          expect(Buffer.from(r.body ?? "", "base64")).toEqual(Buffer.from(audio));
        } else {
          expect(r.body ?? "").not.toContain("audio");
        }
        // Every reply, success or not, is free of the phone number (9.4).
        expect(JSON.stringify(r)).not.toContain(PHONE);
        expect(JSON.stringify(r)).not.toContain(PHONE.slice(1));
      }),
      { numRuns: RUNS },
    );
  });

  it("answers 404 for a tier other than 1 or 2", async () => {
    await fc.assert(
      fc.asyncProperty(
        idArb,
        fc.string({ minLength: 1, maxLength: 6 }).filter((t) => t !== "1" && t !== "2" && !t.includes("/")),
        async (id, tier) => {
          const s: Scenario = { id, tier: 1, incident: open(id), events: [call(1, "Ann")], voiceConfig: VOICE, pollyFails: false, expected: 404 };
          const r = result(await build(s, new Uint8Array([1])).handle(req(id, tier)));
          expect(r.statusCode).toBe(404);
        },
      ),
      { numRuns: RUNS },
    );
  });
});
