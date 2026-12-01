import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { createAudioHandler, type AudioStore, type Synthesizer } from "../../src/operator-audio.js";

const VOICE = JSON.stringify({ voiceId: "Matthew", engine: "neural" });
const PHONE = "+84901234567";
const SECRET_ARN = "arn:aws:polly:us-east-1:123456789012:secret";

const event = {
  rawPath: "/v0/web/operator-audio/inc-1/1",
  requestContext: { http: { method: "GET" } },
} as unknown as APIGatewayProxyEventV2;

const goodStore: AudioStore = {
  getIncident: async () => ({ status: "open", summary: "Checkout errors", occurredAt: "2026-11-20T10:00:00.000Z", level: 2 }),
  listTimeline: async () => [{ type: "call_requested", tier: 1, name: "Ann", at: "2026-11-20T10:00:30.000Z", phone: PHONE }],
};

function run(store: AudioStore, synth: Synthesizer) {
  const logs: Array<{ msg: string; fields: Record<string, unknown> }> = [];
  const h = createAudioHandler({
    store,
    synth,
    voiceConfig: async () => VOICE,
    log: (msg, fields) => logs.push({ msg, fields }),
  });
  return { h, logs };
}

class NamedError extends Error {
  constructor(name: string, message: string) {
    super(message);
    this.name = name;
  }
}

describe("operator audio failure logging", () => {
  it("logs reason polly and the error name when Polly fails", async () => {
    const { h, logs } = run(goodStore, {
      synthesize: async () => {
        throw new NamedError("ThrottlingException", SECRET_ARN);
      },
    });
    const res = (await h.handle(event)) as { statusCode: number };
    expect(res.statusCode).toBe(502);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.msg).toBe("operator_audio_unavailable");
    expect(logs[0]?.fields).toEqual({ incidentId: "inc-1", tier: 1, reason: "polly", error: "ThrottlingException" });
    expect(JSON.stringify(logs)).not.toContain(PHONE);
    expect(JSON.stringify(logs)).not.toContain(SECRET_ARN);
  });

  it("logs reason table_read and the error name when the table read fails", async () => {
    const { h, logs } = run(
      {
        getIncident: async () => {
          throw new NamedError("ProvisionedThroughputExceededException", SECRET_ARN);
        },
        listTimeline: async () => [],
      },
      { synthesize: async () => new Uint8Array([1]) },
    );
    const res = (await h.handle(event)) as { statusCode: number };
    expect(res.statusCode).toBe(502);
    expect(logs[0]?.fields).toEqual({
      incidentId: "inc-1",
      tier: 1,
      reason: "table_read",
      error: "ProvisionedThroughputExceededException",
    });
    expect(JSON.stringify(logs)).not.toContain(SECRET_ARN);
  });

  it("logs reason empty_audio when Polly returns no bytes", async () => {
    const { h, logs } = run(goodStore, { synthesize: async () => new Uint8Array() });
    await h.handle(event);
    expect(logs[0]?.fields["reason"]).toBe("empty_audio");
  });
});
