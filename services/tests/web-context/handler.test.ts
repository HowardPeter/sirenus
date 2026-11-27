// Unit tests for the Context_API handler (control-room-ui 6.3, 6.4, 6.5, 6.6, 6.8, 6.9).
import type { APIGatewayProxyEventV2, Context } from "aws-lambda";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createWebContextHandler, type StoredContextItem, type WebContextDeps } from "../../web-context/handler";
import type { ContextClients } from "../../web-context/clients";
import { readCloudTrail } from "../../web-context/cloudtrail-reader";
import { LOGS_QUERY, POLL_CAP_MS, readLogs } from "../../web-context/logs-reader";
import { isOtherScope } from "../../web-context/scope";
import { captureConsole, type ConsoleCapture } from "../support/console-capture";
import { createFakeClock, type FakeClock } from "../support/fake-clock";
import { createFakeContextAws, type FakeContextAws } from "../support/fake-context-aws";

const FUNCTION_ARN = "arn:aws:lambda:us-east-1:111122223333:function:dev-web-context";
const OWN_ALARM = "arn:aws:cloudwatch:us-east-1:111122223333:alarm:burn";
const OTHER_ALARM = "arn:aws:cloudwatch:us-east-1:999999999999:alarm:burn";
const OCCURRED_AT = "2026-11-20T10:00:00.000Z";
const NOW = Date.parse("2026-11-20T10:05:00.000Z");
const LOG_ROW = [
  { field: "@timestamp", value: "2026-11-20 10:01:00.000" },
  { field: "@message", value: "ERROR checkout failed" },
  { field: "@log", value: "111122223333:/aws/lambda/shop-checkout" },
];

interface Harness {
  readonly deps: WebContextDeps;
  readonly aws: FakeContextAws;
  readonly clock: FakeClock;
  readonly reads: { incident: number; lastEvent: number; cacheGet: number; cachePut: number };
  failCachePut: boolean;
}

type Command = { constructor: { name: string }; input: Record<string, unknown> };

function harness(options: {
  incident?: Record<string, unknown> | undefined;
  tags?: Record<string, string>;
  pollsUntilComplete?: number;
}): Harness {
  const clock = createFakeClock(NOW);
  const aws = createFakeContextAws({
    clock,
    tags: { [OWN_ALARM]: options.tags ?? { "sirenus:logs": "/aws/lambda/shop-" } },
    logGroups: ["/aws/lambda/shop-checkout"],
    insightsRows: [LOG_ROW],
    pollsUntilComplete: options.pollsUntilComplete ?? 0,
  });
  // Routes each SDK command to the fake by its class name.
  const clients = {
    cloudwatch: {
      send: async (cmd: Command) => {
        const tags = await aws.listTags(String(cmd.input["ResourceARN"]));
        return { Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })) };
      },
    },
    logs: {
      send: async (cmd: Command) => {
        switch (cmd.constructor.name) {
          case "DescribeLogGroupsCommand": {
            const names = await aws.describeLogGroups(String(cmd.input["logGroupNamePrefix"]));
            return { logGroups: names.map((logGroupName) => ({ logGroupName })) };
          }
          case "StartQueryCommand":
            return aws.startQuery(cmd.input as never);
          case "GetQueryResultsCommand":
            return aws.getQueryResults(String(cmd.input["queryId"]));
          default:
            await aws.stopQuery(String(cmd.input["queryId"]));
            return {};
        }
      },
    },
    cloudtrail: { send: async (cmd: Command) => aws.lookupEvents(cmd.input as never) },
  } as unknown as ContextClients;

  const reads = { incident: 0, lastEvent: 0, cacheGet: 0, cachePut: 0 };
  const stored = new Map<string, StoredContextItem>();
  const h: Harness = {
    aws,
    clock,
    reads,
    failCachePut: false,
    deps: {
      incidents: {
        getIncident: async () => {
          reads.incident += 1;
          return options.incident;
        },
        getLastEvent: async () => {
          reads.lastEvent += 1;
          return undefined;
        },
      },
      cache: {
        get: async (id) => {
          reads.cacheGet += 1;
          return stored.get(id);
        },
        put: async (id, item) => {
          reads.cachePut += 1;
          if (h.failCachePut) throw new Error("write failed");
          stored.set(id, item);
        },
      },
      getClients: (ref, own) =>
        ref !== undefined && isOtherScope(ref, own) ? { ok: false, reason: "other_account" } : { ok: true, clients },
      readLogs: (input) => readLogs({ ...input, clock }),
      readCloudTrail,
      now: () => NOW,
    },
  };
  return h;
}

const incidentItem = (ref: string): Record<string, unknown> => ({
  incidentId: "inc-1",
  occurredAt: OCCURRED_AT,
  source: { kind: "cloudwatch-alarm", ref },
});

async function call(h: Harness, id: string | undefined): Promise<{ status: number; body: Record<string, any> }> {
  const handler = createWebContextHandler(h.deps);
  const event = {
    pathParameters: id === undefined ? {} : { id },
    queryStringParameters: {},
  } as unknown as APIGatewayProxyEventV2;
  const settled = await h.clock.settle(handler(event, { invokedFunctionArn: FUNCTION_ARN } as Context));
  if (!settled.ok) throw settled.error;
  const result = settled.value as { statusCode: number; body: string };
  return { status: result.statusCode, body: JSON.parse(result.body) };
}

let logs: ConsoleCapture;
beforeEach(() => {
  logs = captureConsole();
});
afterEach(() => logs.restore());

describe("web-context handler", () => {
  it("reads nothing for a malformed incident id (6.9)", async () => {
    for (const id of [undefined, "", "a b", "../x", "x".repeat(81), "inc;1"]) {
      const h = harness({ incident: incidentItem(OWN_ALARM) });
      const res = await call(h, id);
      expect(res.status).toBe(400);
      expect(h.reads).toEqual({ incident: 0, lastEvent: 0, cacheGet: 0, cachePut: 0 });
      expect(h.aws.calls).toHaveLength(0);
    }
  });

  it("answers 404 for an unknown incident and makes no AWS call or cache access (6.8)", async () => {
    const h = harness({ incident: undefined });
    const res = await call(h, "inc-unknown");
    expect(res.status).toBe(404);
    expect(h.reads.incident).toBe(1);
    expect(h.reads.cacheGet).toBe(0);
    expect(h.aws.calls).toHaveLength(0);
  });

  it("answers partial when the query is still running at the poll cap, and stops it (6.4)", async () => {
    const h = harness({ incident: incidentItem(OWN_ALARM), pollsUntilComplete: Infinity });
    const start = h.clock.now();
    const res = await call(h, "inc-1");
    expect(res.status).toBe(200);
    expect(res.body["logs"].status).toBe("partial");
    expect(res.body["cloudtrail"].status).toBe("ok");
    expect(h.aws.stoppedQueries).toEqual(["query-1"]);
    expect(h.clock.now() - start).toBeGreaterThanOrEqual(POLL_CAP_MS);
    expect(h.clock.now() - start).toBeLessThan(POLL_CAP_MS + 1_000);
  });

  it("runs only the constant query (6.3)", async () => {
    const h = harness({ incident: incidentItem(OWN_ALARM) });
    const res = await call(h, "inc-1");
    expect(res.body["logs"].status).toBe("ok");
    const [start] = h.aws.callsOf("startQuery");
    expect((start!.input as { queryString: string }).queryString).toBe(LOGS_QUERY);
  });

  it("replies 'other account' with no sections and makes no AWS call (6.6)", async () => {
    const h = harness({ incident: incidentItem(OTHER_ALARM) });
    const res = await call(h, "inc-1");
    expect(res.status).toBe(200);
    expect(res.body["skipped"]).toBe("other_account");
    expect(res.body).not.toHaveProperty("logs");
    expect(res.body).not.toHaveProperty("cloudtrail");
    expect(h.aws.calls).toHaveLength(0);
    expect(h.reads.cachePut).toBe(0);
  });

  it("gives no logs section and no error when the alarm has no tag (6.5)", async () => {
    const h = harness({ incident: incidentItem(OWN_ALARM), tags: {} });
    const res = await call(h, "inc-1");
    expect(res.status).toBe(200);
    expect(res.body).not.toHaveProperty("logs");
    expect(res.body["cloudtrail"].status).toBe("ok");
    expect(h.aws.callsOf("startQuery")).toHaveLength(0);
    expect(logs.byMsg("context_section_failed")).toHaveLength(0);
  });

  it("still replies when the cache write fails (6.8)", async () => {
    const h = harness({ incident: incidentItem(OWN_ALARM) });
    h.failCachePut = true;
    const res = await call(h, "inc-1");
    expect(res.status).toBe(200);
    expect(res.body["logs"].status).toBe("ok");
    expect(res.body["fetchedAt"]).toBe(NOW);
    expect(h.reads.cachePut).toBe(1);
    expect(logs.byMsg("context_section_failed").some((l) => l.parsed?.["section"] === "cache")).toBe(true);
  });
});
