// Feature: control-room-ui, Property 11
// **Validates: Requirements 9.3, 9.4, 9.5**
import type { DynamoDBStreamEvent } from "aws-lambda";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { createWsPushHandler } from "../../ws-push/handler";

type Outcome = "ok" | "gone" | "other";

const outcome = fc.constantFrom<Outcome>("ok", "gone", "other");
const connections = fc.uniqueArray(fc.tuple(fc.stringMatching(/^[A-Za-z0-9]{4,12}$/), outcome), {
  selector: ([id]) => id,
  minLength: 0,
  maxLength: 8,
});
const eventCount = fc.integer({ min: 1, max: 6 });
const otherStatus = fc.constantFrom<number | undefined>(500, 403, 429, undefined);

function sortKey(seq: number): string {
  return `E#${String(seq).padStart(6, "0")}`;
}

function streamEvent(count: number): DynamoDBStreamEvent {
  return {
    Records: Array.from({ length: count }, (_, i) => ({
      eventName: "INSERT",
      dynamodb: {
        Keys: { sk: { S: sortKey(i + 1) } },
        NewImage: { pk: "inc-1", sk: sortKey(i + 1), seq: i + 1, type: "called" },
      },
    })),
  } as unknown as DynamoDBStreamEvent;
}

function build(conns: ReadonlyArray<readonly [string, Outcome]>, status: number | undefined) {
  const outcomes = new Map(conns);
  const sent = new Map<string, string[]>();
  const deleted: string[] = [];
  const handler = createWsPushHandler({
    connections: {
      list: async () => conns.map(([id]) => id),
      delete: async (id) => {
        deleted.push(id);
      },
    },
    sender: {
      postToConnection: async ({ ConnectionId, Data }) => {
        const o = outcomes.get(ConnectionId);
        if (o === "gone") throw Object.assign(new Error("gone"), { $metadata: { httpStatusCode: 410 } });
        if (o === "other") {
          throw Object.assign(new Error("boom"), status === undefined ? {} : { $metadata: { httpStatusCode: status } });
        }
        sent.set(ConnectionId, [...(sent.get(ConnectionId) ?? []), Data]);
      },
    },
    unmarshall: (image) => image,
  });
  return { handler, sent, deleted };
}

describe("ws-push property 11", () => {
  it("ok connections get every event unchanged and in order; 410 connections are deleted; other failures stop nothing else", async () => {
    await fc.assert(
      fc.asyncProperty(connections, eventCount, otherStatus, async (conns, count, status) => {
        const { handler, sent, deleted } = build(conns, status);
        expect(await handler(streamEvent(count))).toEqual({ batchItemFailures: [] });

        // The stored item minus pk and sk, in stream order (9.3).
        const expected = Array.from({ length: count }, (_, i) => ({
          kind: "timeline",
          event: { seq: i + 1, type: "called" },
        }));

        for (const [id, o] of conns) {
          if (o === "ok") {
            expect((sent.get(id) ?? []).map((d) => JSON.parse(d) as unknown)).toEqual(expected);
          } else {
            expect(sent.get(id)).toBeUndefined();
          }
        }
        // A connection stops after its first failed send, so each 410 connection is deleted exactly once (9.4).
        const gone = conns.filter(([, o]) => o === "gone").map(([id]) => id);
        expect([...deleted].sort()).toEqual([...gone].sort());
      }),
      { numRuns: 100 },
    );
  });
});
