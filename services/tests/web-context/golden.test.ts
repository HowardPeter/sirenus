// Golden wire replies of the context route (control-room-wire-fix design "Golden files").
// The files capture the handler output; change them only with `vitest -u`. Validates: Requirements 2.13, 3.6
import type { APIGatewayProxyEventV2, Context } from "aws-lambda";
import { describe, expect, it } from "vitest";
import type { ContextClients } from "../../web-context/clients";
import { readCloudTrail } from "../../web-context/cloudtrail-reader";
import { createWebContextHandler, type StoredContextItem } from "../../web-context/handler";
import { readLogs } from "../../web-context/logs-reader";
import { isOtherScope } from "../../web-context/scope";
import { createFakeClock } from "../support/fake-clock";
import { awsError, createFakeContextAws } from "../support/fake-context-aws";

const FUNCTION_ARN = "arn:aws:lambda:us-east-1:111122223333:function:dev-web-context";
const OWN_ALARM = "arn:aws:cloudwatch:us-east-1:111122223333:alarm:burn";
const OTHER_ALARM = "arn:aws:cloudwatch:us-east-1:999999999999:alarm:burn";
const NOW = Date.parse("2026-11-20T10:05:00.000Z");

const LOG_ROWS = [
  [
    { field: "@timestamp", value: "2026-11-20 10:02:00.000" },
    { field: "@message", value: "ERROR checkout failed" },
    { field: "@log", value: "111122223333:/aws/lambda/shop-checkout" },
  ],
  [
    { field: "@timestamp", value: "2026-11-20 10:01:00.000" },
    { field: "@message", value: "timeout calling payments" },
    { field: "@log", value: "111122223333:/aws/lambda/shop-payments" },
  ],
];

const TRAIL_EVENTS = [
  {
    EventId: "e1",
    EventName: "UpdateFunctionConfiguration",
    EventSource: "lambda.amazonaws.com",
    EventTime: new Date("2026-11-20T10:03:00.000Z"),
    Username: "deploy-role",
    Resources: [{ ResourceType: "AWS::Lambda::Function", ResourceName: "shop-checkout" }],
  },
  // Unknown time: the reader answers an empty string.
  { EventId: "e2", EventName: "PutParameter", EventSource: "ssm.amazonaws.com", Username: "admin" },
];

type Command = { constructor: { name: string }; input: Record<string, unknown> };

async function reply(options: { ref: string; tags: Record<string, string>; throttled?: boolean }): Promise<string> {
  const clock = createFakeClock(NOW);
  const aws = createFakeContextAws({
    clock,
    tags: { [OWN_ALARM]: options.tags },
    logGroups: ["/aws/lambda/shop-checkout", "/aws/lambda/shop-payments"],
    insightsRows: LOG_ROWS,
  });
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
    cloudtrail: {
      send: async () => {
        if (options.throttled) throw awsError("ThrottlingException");
        return { Events: TRAIL_EVENTS };
      },
    },
  } as unknown as ContextClients;

  const stored = new Map<string, StoredContextItem>();
  const handler = createWebContextHandler({
    incidents: {
      getIncident: async () => ({
        incidentId: "inc-1",
        occurredAt: "2026-11-20T10:00:00.000Z",
        source: { kind: "cloudwatch-alarm", ref: options.ref },
      }),
      getLastEvent: async () => undefined,
    },
    cache: {
      get: async (id) => stored.get(id),
      put: async (id, item) => void stored.set(id, item),
    },
    getClients: (ref, own) =>
      ref !== undefined && isOtherScope(ref, own) ? { ok: false, reason: "other_account" } : { ok: true, clients },
    readLogs: (input) => readLogs({ ...input, clock }),
    readCloudTrail,
    now: () => NOW,
  });
  const event = { pathParameters: { id: "inc-1" }, queryStringParameters: {} } as unknown as APIGatewayProxyEventV2;
  const settled = await clock.settle(handler(event, { invokedFunctionArn: FUNCTION_ARN } as Context));
  if (!settled.ok) throw settled.error;
  const res = settled.value as { statusCode: number; body: string };
  expect(res.statusCode).toBe(200);
  return JSON.stringify(JSON.parse(res.body), null, 2) + "\n";
}

describe("web-context golden replies", () => {
  it("ok: logs and CloudTrail, one CloudTrail event with an unknown time", async () => {
    const text = await reply({ ref: OWN_ALARM, tags: { "sirenus:logs": "/aws/lambda/shop-" } });
    await expect(text).toMatchFileSnapshot("../golden/web-context-ok.json");
  });

  it("no-logs: no logs section", async () => {
    const text = await reply({ ref: OWN_ALARM, tags: {} });
    await expect(text).toMatchFileSnapshot("../golden/web-context-no-logs.json");
  });

  it("other-account: skipped only", async () => {
    const text = await reply({ ref: OTHER_ALARM, tags: {} });
    await expect(text).toMatchFileSnapshot("../golden/web-context-other-account.json");
  });

  it("throttled: CloudTrail throttled, logs ok", async () => {
    const text = await reply({
      ref: OWN_ALARM,
      tags: { "sirenus:logs": "/aws/lambda/shop-" },
      throttled: true,
    });
    await expect(text).toMatchFileSnapshot("../golden/web-context-throttled.json");
  });
});
