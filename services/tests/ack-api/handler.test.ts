import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it, vi } from "vitest";
import type { AckResult } from "../../ack-api/ack";
import { createAckHandler } from "../../ack-api/handler";

function event(body: unknown, isBase64Encoded = false): APIGatewayProxyEventV2 {
  const raw = typeof body === "string" ? body : JSON.stringify(body);
  return {
    body: isBase64Encoded ? Buffer.from(raw).toString("base64") : raw,
    isBase64Encoded,
  } as APIGatewayProxyEventV2;
}

function handlerFor(result: AckResult | Error) {
  const recordAck = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  return { handle: createAckHandler({ recordAck }), recordAck };
}

const valid = { incidentId: "inc-1", channel: "phone" };

describe("ack handler", () => {
  it.each([
    [{ result: "acked", tier: 1, channel: "phone" } as AckResult, 200, "acked"],
    [{ result: "already_acked", tier: 1, channel: "web" } as AckResult, 200, "already_acked"],
    [{ result: "not_waiting" } as AckResult, 409, "not_waiting"],
    [{ result: "not_found" } as AckResult, 404, "not_found"],
  ])("maps %j to %i", async (outcome, status, result) => {
    const { handle } = handlerFor(outcome);
    const res = (await handle(event(valid))) as { statusCode: number; body: string };
    expect(res.statusCode).toBe(status);
    expect(JSON.parse(res.body).result).toBe(result);
  });

  it("answers 500 internal_error on a failure", async () => {
    const { handle } = handlerFor(new Error("x"));
    const res = (await handle(event(valid))) as { statusCode: number; body: string };
    expect(res.statusCode).toBe(500);
    expect(JSON.parse(res.body)).toEqual({ result: "internal_error" });
  });

  it.each([
    ["no body", {} as APIGatewayProxyEventV2],
    ["not json", event("{nope")],
    ["array", event([])],
    ["missing id", event({ channel: "web" })],
    ["bad id", event({ incidentId: "a b", channel: "web" })],
    ["bad channel", event({ incidentId: "inc-1", channel: "sms" })],
    ["missing channel", event({ incidentId: "inc-1" })],
  ])("answers 400 and calls nothing for %s", async (_name, ev) => {
    const { handle, recordAck } = handlerFor({ result: "not_found" });
    const res = (await handle(ev)) as { statusCode: number; body: string };
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).result).toBe("bad_request");
    expect(recordAck).not.toHaveBeenCalled();
  });

  it("decodes a base64 body", async () => {
    const { handle, recordAck } = handlerFor({ result: "acked", tier: 1, channel: "phone" });
    await handle(event(valid, true));
    expect(recordAck).toHaveBeenCalledWith("inc-1", "phone");
  });
});
