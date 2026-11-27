// Requirements 9.1
import type { APIGatewayProxyWebsocketEventV2 } from "aws-lambda";
import { describe, expect, it } from "vitest";
import { CONNECTION_TTL_SECONDS, createWsConnectHandler } from "../../ws-connect/handler";

function event(eventType: "CONNECT" | "DISCONNECT", connectionId = "abc="): APIGatewayProxyWebsocketEventV2 {
  return { requestContext: { eventType, connectionId } } as unknown as APIGatewayProxyWebsocketEventV2;
}

function build(fail = false) {
  const puts: Array<[string, number]> = [];
  const deletes: string[] = [];
  const handler = createWsConnectHandler({
    store: {
      put: async (id, expiresAt) => {
        if (fail) throw new Error("down");
        puts.push([id, expiresAt]);
      },
      delete: async (id) => {
        if (fail) throw new Error("down");
        deletes.push(id);
      },
    },
    now: () => 1_700_000_000_500,
  });
  return { handler, puts, deletes };
}

describe("ws-connect handler", () => {
  it("stores the connection with a 2 h expiry on connect", async () => {
    const { handler, puts } = build();
    expect(await handler(event("CONNECT"))).toEqual({ statusCode: 200 });
    expect(CONNECTION_TTL_SECONDS).toBe(7200);
    expect(puts).toEqual([["abc=", 1_700_000_000 + 7200]]);
  });

  it("deletes the connection on disconnect", async () => {
    const { handler, puts, deletes } = build();
    expect(await handler(event("DISCONNECT"))).toEqual({ statusCode: 200 });
    expect(deletes).toEqual(["abc="]);
    expect(puts).toEqual([]);
  });

  it("refuses a failed connect and accepts a failed disconnect", async () => {
    const { handler } = build(true);
    expect(await handler(event("CONNECT"))).toEqual({ statusCode: 500 });
    expect(await handler(event("DISCONNECT"))).toEqual({ statusCode: 200 });
  });
});
