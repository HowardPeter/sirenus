/**
 * Golden decode of the one-incident reply (control-room-wire-fix, Property 5, 2.10, 2.13, 3.1).
 * The reply matches the screen type, so the mapped value equals the handler output, `details` included.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLiveSource } from "../../src/data/live/live-source";

const goldenPath = join(__dirname, "..", "..", "..", "services", "tests", "golden", "web-read-incident.json");

function sourceServing(body: string) {
  const fetchFn = (async () => ({ status: 200, text: async () => body })) as unknown as typeof fetch;
  return createLiveSource({
    config: { apiUrl: "https://api.test", wsUrl: "wss://ws.test" },
    session: { getAccessToken: () => "token" },
    fetchFn,
    createSocket: () => ({ start() {}, stop() {} }) as never,
  });
}

describe("incident golden maps to IncidentDetail (3.1, 2.10, 2.13)", () => {
  it("returns the incident with details and the full timeline", async () => {
    const id = "inc-detail-1";
    const result = await sourceServing(readFileSync(goldenPath, "utf8")).getIncident(id);
    expect(result).toEqual({
      ok: true,
      value: {
        incident: {
          incidentId: id,
          status: "open",
          level: 3,
          summary: "5xx burn rate",
          occurredAt: "2026-11-21T10:00:00.000Z",
          source: {
            kind: "cloudwatch-alarm",
            ref: "arn:aws:cloudwatch:us-east-1:111111111111:alarm:golden",
          },
          lightLevel: 3,
          details: { alarm: "golden", burnRate: 14.4, windows: ["5m", "1h"] },
        },
        timeline: [
          { incidentId: id, seq: 1, at: "2026-11-21T10:00:00.000Z", type: "opened", sourceOccurredAt: "2026-11-21T10:00:00.000Z" },
          { incidentId: id, seq: 2, at: "2026-11-21T10:00:05.000Z", type: "call_requested", tier: 1, name: "Ada", role: "primary" },
          { incidentId: id, seq: 3, at: "2026-11-21T10:02:05.000Z", type: "escalated", tier: 2 },
          { incidentId: id, seq: 4, at: "2026-11-21T10:03:00.000Z", type: "acked", channel: "phone", tier: 2, name: "Grace", role: "secondary" },
          { incidentId: id, seq: 5, at: "2026-11-21T10:10:00.000Z", type: "closed", sourceOccurredAt: "2026-11-21T10:10:00.000Z" },
        ],
        serverTime: 1795000000000,
      },
    });
  });
});
