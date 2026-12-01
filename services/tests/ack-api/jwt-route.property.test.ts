// Feature: control-room-ui, Property 12
// **Validates: Requirements 11.3, 11.7, 11.8**
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { AckResult } from "../../ack-api/ack";
import { createAckHandler } from "../../ack-api/handler";

const ACKED: AckResult = { result: "acked", tier: 1, channel: "web" };

function build() {
  const recordAck = vi.fn(async () => ACKED);
  return { handle: createAckHandler({ recordAck }), recordAck };
}

function event(body: Record<string, unknown>, jwt: boolean): APIGatewayProxyEventV2 {
  return {
    body: JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: jwt ? { authorizer: { jwt: { claims: { sub: "demo" } } } } : {},
  } as unknown as APIGatewayProxyEventV2;
}

const incidentId = fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/);
const tier = fc.option(fc.constantFrom(1, 2), { nil: undefined });
// Any body channel, or none: valid, invalid strings, other JSON types, and absent.
const anyChannel = fc.oneof(
  fc.constantFrom<unknown>("web", "phone"),
  fc.string(),
  fc.integer(),
  fc.constant(null),
  fc.boolean(),
  fc.constant(undefined),
);

function body(id: string, channel: unknown, t: number | undefined): Record<string, unknown> {
  const b: Record<string, unknown> = { incidentId: id };
  if (channel !== undefined) b.channel = channel;
  if (t !== undefined) b.tier = t;
  return b;
}

describe("Property 12: channel on the JWT route", () => {
  it("absent or `web` records `web` on the JWT route (Property 16 covers `phone` and invalid values)", async () => {
    await fc.assert(
      fc.asyncProperty(incidentId, fc.constantFrom<unknown>("web", undefined), tier, async (id, channel, t) => {
        const { handle, recordAck } = build();
        const res = (await handle(event(body(id, channel, t), true))) as { statusCode: number };
        expect(res.statusCode).toBe(200);
        expect(recordAck).toHaveBeenCalledTimes(1);
        const call = recordAck.mock.calls[0] as unknown as unknown[];
        expect(call[0]).toBe(id);
        expect(call[1]).toBe("web");
        expect(call[2]).toBe(t);
      }),
      { numRuns: 100 },
    );
  });

  it("the IAM route keeps its channel, and rejects a missing or invalid one", async () => {
    await fc.assert(
      fc.asyncProperty(incidentId, anyChannel, tier, async (id, channel, t) => {
        const { handle, recordAck } = build();
        const res = (await handle(event(body(id, channel, t), false))) as { statusCode: number };
        if (channel === "web" || channel === "phone") {
          expect(res.statusCode).toBe(200);
          expect(recordAck).toHaveBeenCalledTimes(1);
          const call = recordAck.mock.calls[0] as unknown as unknown[];
          expect(call[0]).toBe(id);
          expect(call[1]).toBe(channel);
          expect(call[2]).toBe(t);
        } else {
          expect(res.statusCode).toBe(400);
          expect(recordAck).not.toHaveBeenCalled();
        }
      }),
      { numRuns: 100 },
    );
  });
});
