import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { describe, expect, it, vi } from "vitest";
import type { AckResult } from "../../ack-api/ack";
import { createAckHandler } from "../../ack-api/handler";

function jwtEvent(body: unknown): APIGatewayProxyEventV2 {
  return {
    body: JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: { authorizer: { jwt: { claims: { sub: "demo-user" } } } },
  } as unknown as APIGatewayProxyEventV2;
}

function iamEvent(body: unknown): APIGatewayProxyEventV2 {
  return { body: JSON.stringify(body), isBase64Encoded: false } as APIGatewayProxyEventV2;
}

function handlerFor(result: AckResult) {
  const recordAck = vi.fn(async () => result);
  return { handle: createAckHandler({ recordAck }), recordAck };
}

type Reply = { statusCode: number; body: string };

describe("ack handler, JWT route", () => {
  it("accepts a body without a channel and records the ack on web (11.7)", async () => {
    const { handle, recordAck } = handlerFor({ result: "acked", tier: 1, channel: "web" });
    const res = (await handle(jwtEvent({ incidentId: "inc-1" }))) as Reply;
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ result: "acked", tier: 1, channel: "web" });
    expect(recordAck).toHaveBeenCalledWith("inc-1", "web");
  });

  it("passes an optional tier to the ack and records web", async () => {
    const { handle, recordAck } = handlerFor({ result: "acked", tier: 2, channel: "web" });
    await handle(jwtEvent({ incidentId: "inc-1", tier: 2 }));
    expect(recordAck).toHaveBeenCalledWith("inc-1", "web", 2);
  });

  it("records a body channel of phone as phone (11.12)", async () => {
    const { handle, recordAck } = handlerFor({ result: "acked", tier: 1, channel: "phone" });
    await handle(jwtEvent({ incidentId: "inc-1", channel: "phone" }));
    expect(recordAck).toHaveBeenCalledWith("inc-1", "phone");
  });

  it("answers 400 for any other body channel (11.13)", async () => {
    const { handle, recordAck } = handlerFor({ result: "acked", tier: 1, channel: "web" });
    const res = (await handle(jwtEvent({ incidentId: "inc-1", channel: "sms" }))) as Reply;
    expect(res.statusCode).toBe(400);
    expect(recordAck).not.toHaveBeenCalled();
  });

  it("a second ack gets the existing already_acked reply with the first ack's data (11.6)", async () => {
    const { handle } = handlerFor({ result: "already_acked", tier: 1, channel: "phone" });
    const res = (await handle(jwtEvent({ incidentId: "inc-1" }))) as Reply;
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ result: "already_acked", tier: 1, channel: "phone" });
  });

  it("still rejects a missing or malformed incident id with 400", async () => {
    const { handle, recordAck } = handlerFor({ result: "not_found" });
    for (const body of [{}, { incidentId: "a b" }]) {
      const res = (await handle(jwtEvent(body))) as Reply;
      expect(res.statusCode).toBe(400);
    }
    expect(recordAck).not.toHaveBeenCalled();
  });
});

describe("ack handler, IAM route unchanged (11.8)", () => {
  it("still answers 400 for a body without a channel", async () => {
    const { handle, recordAck } = handlerFor({ result: "not_found" });
    const res = (await handle(iamEvent({ incidentId: "inc-1" }))) as Reply;
    expect(res.statusCode).toBe(400);
    expect(recordAck).not.toHaveBeenCalled();
  });

  it("keeps the body channel", async () => {
    const { handle, recordAck } = handlerFor({ result: "acked", tier: 1, channel: "phone" });
    await handle(iamEvent({ incidentId: "inc-1", channel: "phone" }));
    expect(recordAck).toHaveBeenCalledWith("inc-1", "phone");
  });
});
