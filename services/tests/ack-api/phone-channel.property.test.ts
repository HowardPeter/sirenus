// Feature: virtual-phone, Property 16
// **Validates: Requirements 9.6**
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { AckResult } from "../../ack-api/ack";
import { createAckHandler } from "../../ack-api/handler";

function build() {
  const recordAck = vi.fn(async (): Promise<AckResult> => ({ result: "acked", tier: 1, channel: "web" }));
  return { handle: createAckHandler({ recordAck }), recordAck };
}

function jwtEvent(body: Record<string, unknown>): APIGatewayProxyEventV2 {
  return {
    body: JSON.stringify(body),
    isBase64Encoded: false,
    requestContext: { authorizer: { jwt: { claims: { sub: "demo" } } } },
  } as unknown as APIGatewayProxyEventV2;
}

const incidentId = fc.stringMatching(/^[A-Za-z0-9_-]{1,40}$/);
const tier = fc.option(fc.constantFrom(1, 2), { nil: undefined });
const otherChannel = fc.oneof(
  fc.string().filter((s) => s !== "web" && s !== "phone"),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.string(), { maxLength: 2 }),
  fc.constant({}),
);

function body(id: string, channel: unknown, absent: boolean, t: number | undefined): Record<string, unknown> {
  const b: Record<string, unknown> = { incidentId: id };
  if (!absent) b.channel = channel;
  if (t !== undefined) b.tier = t;
  return b;
}

describe("Property 16: signed-in route channel values", () => {
  it("absent or `web` records web, `phone` records phone", async () => {
    await fc.assert(
      fc.asyncProperty(
        incidentId,
        fc.constantFrom<"absent" | "web" | "phone">("absent", "web", "phone"),
        tier,
        async (id, kind, t) => {
          const { handle, recordAck } = build();
          const res = (await handle(jwtEvent(body(id, kind, kind === "absent", t)))) as { statusCode: number };
          expect(res.statusCode).toBe(200);
          expect(recordAck).toHaveBeenCalledTimes(1);
          const call = recordAck.mock.calls[0] as unknown as unknown[];
          expect(call[0]).toBe(id);
          expect(call[1]).toBe(kind === "phone" ? "phone" : "web");
          expect(call[2]).toBe(t);
        },
      ),
      { numRuns: 100 },
    );
  });

  it("any other value is a client error and records nothing", async () => {
    await fc.assert(
      fc.asyncProperty(incidentId, otherChannel, tier, async (id, channel, t) => {
        const { handle, recordAck } = build();
        const res = (await handle(jwtEvent(body(id, channel, false, t)))) as { statusCode: number; body: string };
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body).result).toBe("bad_request");
        expect(recordAck).not.toHaveBeenCalled();
      }),
      { numRuns: 100 },
    );
  });
});
