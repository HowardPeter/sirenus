// Feature: escalation-engine, Property 8: Input validation (ack request part)
// **Validates: Requirements 5.8**
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { asyncStore } from "../support/async-memory-store";
import { MemoryTable } from "../support/memory-table";
import { incidentKey, rosterEntryKey } from "../../engine/table";
import { recordAck } from "../../ack-api/ack";
import { createAckHandler } from "../../ack-api/handler";

const RUNS = { numRuns: 100 };
const ID = "inc-1";
const GOOD_ID = /^[A-Za-z0-9_-]{1,80}$/;

const badChannel: fc.Arbitrary<unknown> = fc.oneof(
  fc.string().filter((s) => s !== "web" && s !== "phone"),
  fc.constantFrom("WEB", "Phone", "sms", "", " web", "web "),
  fc.integer(),
  fc.boolean(),
  fc.constant(null),
  fc.array(fc.string(), { maxLength: 2 }),
  fc.constant(undefined),
);

const badId: fc.Arbitrary<unknown> = fc.oneof(
  fc.string().filter((s) => !GOOD_ID.test(s)),
  fc.string({ minLength: 81, maxLength: 120 }).map((s) => `a${s}`).filter((s) => !GOOD_ID.test(s)),
  fc.constantFrom("", "a b", "a#b", "a/b", "../x", "a\nb"),
  fc.integer(),
  fc.constant(null),
  fc.constant(undefined),
);

const goodChannel = fc.constantFrom("web", "phone");

const badRequestBody: fc.Arbitrary<string> = fc.oneof(
  fc.tuple(badChannel, fc.constant(ID)).map(([channel, incidentId]) => JSON.stringify({ incidentId, channel })),
  fc.tuple(goodChannel, badId).map(([channel, incidentId]) => JSON.stringify({ incidentId, channel })),
  fc.tuple(badChannel, badId).map(([channel, incidentId]) => JSON.stringify({ incidentId, channel })),
  goodChannel.map((channel) => JSON.stringify({ channel })),
  fc.string().filter((s) => {
    try {
      const v: unknown = JSON.parse(s);
      return typeof v !== "object" || v === null || Array.isArray(v);
    } catch {
      return true;
    }
  }),
);

function setup() {
  const table = new MemoryTable();
  table.put({ ...rosterEntryKey(1), name: "Ada", role: "primary", tier: 1, phoneParameterName: "/p/1" });
  table.put({
    ...incidentKey(ID),
    status: "open",
    level: 2,
    tierStage: "tier1",
    seqCounter: 3,
    started: true,
    waitToken: "tok-1",
  });
  const sent: string[] = [];
  const deps = {
    store: asyncStore(table),
    tasks: {
      async sendTaskSuccess(token: string) {
        sent.push(token);
      },
    },
    now: () => new Date("2026-01-01T00:00:00.000Z"),
    sleep: async () => {},
  };
  const handle = createAckHandler({ recordAck: (id, channel) => recordAck(deps, id, channel) });
  return { table, sent, handle };
}

describe("Feature: escalation-engine, Property 8: ack request validation", () => {
  it("any bad channel or missing/malformed id answers 400, writes nothing and releases nothing", async () => {
    await fc.assert(
      fc.asyncProperty(badRequestBody, async (body) => {
        const { table, sent, handle } = setup();
        const writesBefore = table.writes;
        const itemsBefore = table.scan();
        const res = (await handle({ body, isBase64Encoded: false } as APIGatewayProxyEventV2)) as {
          statusCode: number;
          body: string;
        };
        expect(res.statusCode).toBe(400);
        expect(JSON.parse(res.body)).toEqual({ result: "bad_request" });
        expect(table.writes).toBe(writesBefore);
        expect(table.scan()).toEqual(itemsBefore);
        expect(sent).toHaveLength(0);
      }),
      RUNS,
    );
  });

  it("a request without a body answers 400 and writes nothing", async () => {
    const { table, sent, handle } = setup();
    const writesBefore = table.writes;
    const res = (await handle({} as APIGatewayProxyEventV2)) as { statusCode: number };
    expect(res.statusCode).toBe(400);
    expect(table.writes).toBe(writesBefore);
    expect(sent).toHaveLength(0);
  });
});
