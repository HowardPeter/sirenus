/**
 * Golden decode of the list reply (control-room-wire-fix, Property 5, 2.10, 2.13, 3.1).
 * The list wire already matches the screen type, so the mapped value equals the handler output.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLiveSource } from "../../src/data/live/live-source";

const goldenPath = join(__dirname, "..", "..", "..", "services", "tests", "golden", "web-read-list.json");

function sourceServing(body: string) {
  const fetchFn = (async () => ({ status: 200, text: async () => body })) as unknown as typeof fetch;
  return createLiveSource({
    config: { apiUrl: "https://api.test", wsUrl: "wss://ws.test" },
    session: { getAccessToken: () => "token" },
    fetchFn,
    createSocket: () => ({ start() {}, stop() {} }) as never,
  });
}

describe("list golden maps to IncidentList (3.1, 2.13)", () => {
  it("returns the two open incidents, one without a light level", async () => {
    const result = await sourceServing(readFileSync(goldenPath, "utf8")).listIncidents({ status: "open" });
    const source = {
      kind: "cloudwatch-alarm",
      ref: "arn:aws:cloudwatch:us-east-1:111111111111:alarm:golden",
    };
    expect(result).toEqual({
      ok: true,
      value: {
        incidents: [
          {
            incidentId: "inc-open-1",
            status: "open",
            level: 2,
            summary: "5xx burn rate",
            occurredAt: "2026-11-20T10:00:00.000Z",
            source,
            lightLevel: 2,
          },
          {
            incidentId: "inc-open-2",
            status: "open",
            level: 3,
            summary: "p99 latency",
            occurredAt: "2026-11-20T09:00:00.000Z",
            source,
          },
        ],
        serverTime: 1795000000000,
      },
    });
  });
});
