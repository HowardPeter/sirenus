// Requirements 9.6
import type { DynamoDBRecord, DynamoDBStreamEvent } from "aws-lambda";
import { afterEach, describe, expect, it } from "vitest";
import { createWsPushHandler } from "../../ws-push/handler";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";

function record(eventName: string, sk: string): DynamoDBRecord {
  return {
    eventName,
    dynamodb: { Keys: { sk: { S: sk } }, NewImage: { pk: "inc-1", sk, seq: 1, type: "called" } },
  } as unknown as DynamoDBRecord;
}

function build(listFails = false) {
  const sent: string[] = [];
  let listCalls = 0;
  const handler = createWsPushHandler({
    connections: {
      list: async () => {
        listCalls++;
        if (listFails) throw new Error("query failed");
        return ["c1"];
      },
      delete: async () => {},
    },
    sender: {
      postToConnection: async ({ Data }) => {
        sent.push(Data);
      },
    },
    unmarshall: (image) => image,
  });
  return { handler, sent, listCalls: () => listCalls };
}

const batch = (...records: DynamoDBRecord[]) => ({ Records: records }) as DynamoDBStreamEvent;

describe("ws-push handler", () => {
  let capture: ConsoleCapture | undefined;
  afterEach(() => capture?.restore());

  it("sends an E# insert", async () => {
    const { handler, sent } = build();
    await handler(batch(record("INSERT", "E#000001")));
    expect(sent.map((d) => JSON.parse(d) as unknown)).toEqual([
      { kind: "timeline", event: { seq: 1, type: "called" } },
    ]);
  });

  it("sends nothing for a non-E# key or a non-insert record, and does not list connections", async () => {
    const { handler, sent, listCalls } = build();
    const result = await handler(
      batch(record("INSERT", "META"), record("MODIFY", "E#000001"), record("REMOVE", "E#000002")),
    );
    expect(result).toEqual({ batchItemFailures: [] });
    expect(sent).toEqual([]);
    expect(listCalls()).toBe(0);
  });

  it("logs the batch failure when the connection list fails, and does not retry the batch", async () => {
    capture = captureConsole();
    const { handler, sent } = build(true);
    expect(await handler(batch(record("INSERT", "E#000001")))).toEqual({ batchItemFailures: [] });
    expect(sent).toEqual([]);
    const lines = capture.byMsg("ws_push_batch_failed");
    expect(lines).toHaveLength(1);
    expect(lines[0]?.parsed?.["errorName"]).toBe("Error");
  });
});
