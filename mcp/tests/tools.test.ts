import { readFileSync } from "node:fs";
import { DynamoDBDocumentClient, GetCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigError, fileOutputsLoader, outputsPath } from "../src/config.js";
import {
  ackIncident,
  getTimeline,
  resolveIncident,
  triggerIncident,
  type Deps,
  type ToolResult,
} from "../src/tools.js";

const Ajv2020 = (Ajv2020Module as any).default ?? Ajv2020Module;
const addFormats = (addFormatsModule as any).default ?? addFormatsModule;
const schema = JSON.parse(
  readFileSync(new URL("../../contracts/incident-event/v0/schema.json", import.meta.url), "utf8"),
);
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateEvent = ajv.compile(schema);

const SECRET_AUTH = "AWS4-HMAC-SHA256 Credential=AKIASECRET/20261204/us-east-1/execute-api/aws4_request";
const OUTPUTS = {
  region: "us-east-1",
  ingest_url: "https://abc.execute-api.us-east-1.amazonaws.com/v0/incident-events",
  ack_url: "https://abc.execute-api.us-east-1.amazonaws.com/v0/acks",
  table_name: "t",
  call_mode: "stub",
};

const ddbMock = mockClient(DynamoDBDocumentClient);
const doc = DynamoDBDocumentClient.from(new DynamoDBClient({ region: "us-east-1" }));

function makeDeps(over: { outputs?: Record<string, unknown>; responses?: Response[] } = {}) {
  const responses = [...(over.responses ?? [])];
  const fetchMock = vi.fn(async () => responses.shift() ?? new Response("{}", { status: 202 }));
  let n = 0;
  const deps: Deps = {
    loadOutputs: () => over.outputs ?? OUTPUTS,
    fetch: fetchMock as unknown as typeof fetch,
    sign: async () => ({ authorization: SECRET_AUTH, "x-amz-date": "20261204T000000Z" }),
    db: () => doc,
    sleep: vi.fn(async () => {}),
    now: () => new Date("2026-12-04T10:00:00.000Z"),
    newId: () => `id${++n}`,
  };
  return { deps, fetchMock };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const text = (r: ToolResult) => r.content[0]!.text;
const sentBody = (fetchMock: ReturnType<typeof vi.fn>, call = 0) => JSON.parse((fetchMock.mock.calls[call] as any)[1].body);

beforeEach(() => ddbMock.reset());

describe("trigger_incident", () => {
  it("sends a signed open event that passes the contract schema and returns the incident id", async () => {
    ddbMock.on(GetCommand).resolves({ Item: { openIncidentId: "inc-1" } });
    const { deps, fetchMock } = makeDeps();
    const res = await triggerIncident(deps, {});
    expect(res.isError).toBeUndefined();
    expect(JSON.parse(text(res))).toEqual({ incidentId: "inc-1", dedupKey: "manual:sirenus-mcp:id1", httpStatus: 202 });

    const event = sentBody(fetchMock);
    expect(validateEvent(event), JSON.stringify(validateEvent.errors)).toBe(true);
    expect(event).toMatchObject({ action: "open", level: 2, source: { kind: "manual", ref: "sirenus-mcp" } });
    const headers = (fetchMock.mock.calls[0] as any)[1].headers;
    expect(headers.authorization).toBe(SECRET_AUTH);
    expect(text(res)).not.toContain("AKIASECRET");
    expect(ddbMock.commandCalls(GetCommand)[0]!.args[0].input).toMatchObject({
      Key: { pk: "KEY#manual:sirenus-mcp:id1", sk: "STATE" },
      ConsistentRead: true,
    });
  });

  it("errors with the status and body when ingest does not answer 202", async () => {
    const { deps } = makeDeps({ responses: [json(403, { message: "Forbidden" })] });
    const res = await triggerIncident(deps, {});
    expect(res.isError).toBe(true);
    expect(JSON.parse(text(res))).toMatchObject({ error: "ingest_rejected", httpStatus: 403, body: { message: "Forbidden" } });
  });

  it("errors with the dedup key when the incident never opens", async () => {
    ddbMock.on(GetCommand).resolves({});
    const { deps } = makeDeps();
    const res = await triggerIncident(deps, {});
    expect(res.isError).toBe(true);
    expect(JSON.parse(text(res)).dedupKey).toBe("manual:sirenus-mcp:id1");
    expect(ddbMock.commandCalls(GetCommand)).toHaveLength(11);
  });

  it("refuses call_mode real without confirmRealCall and sends nothing", async () => {
    const { deps, fetchMock } = makeDeps({ outputs: { ...OUTPUTS, call_mode: "real" } });
    const res = await triggerIncident(deps, {});
    expect(res.isError).toBe(true);
    expect(JSON.parse(text(res)).error).toBe("real_call_not_confirmed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("proceeds in real mode with confirmRealCall true", async () => {
    ddbMock.on(GetCommand).resolves({ Item: { openIncidentId: "inc-1" } });
    const { deps, fetchMock } = makeDeps({ outputs: { ...OUTPUTS, call_mode: "real" } });
    const res = await triggerIncident(deps, { confirmRealCall: true });
    expect(res.isError).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("resolve_incident", () => {
  it("sends a signed resolve event with the same dedupKey and no level", async () => {
    const { deps, fetchMock } = makeDeps();
    const res = await resolveIncident(deps, { dedupKey: "manual:sirenus-mcp:abc" });
    expect(JSON.parse(text(res))).toEqual({ httpStatus: 202 });
    const event = sentBody(fetchMock);
    expect(validateEvent(event), JSON.stringify(validateEvent.errors)).toBe(true);
    expect(event).toMatchObject({ action: "resolve", dedupKey: "manual:sirenus-mcp:abc" });
    expect(event).not.toHaveProperty("level");
    expect((fetchMock.mock.calls[0] as any)[1].headers.authorization).toBe(SECRET_AUTH);
  });
});

describe("ack_incident", () => {
  it("returns the ack API body as is", async () => {
    const { deps, fetchMock } = makeDeps({ responses: [json(200, { result: "acked", tier: 1, channel: "web" })] });
    const res = await ackIncident(deps, { incidentId: "inc-1" });
    expect(JSON.parse(text(res))).toEqual({ httpStatus: 200, result: "acked", tier: 1, channel: "web" });
    expect(sentBody(fetchMock)).toEqual({ incidentId: "inc-1", channel: "web" });
    expect(text(res)).not.toContain("AKIASECRET");
  });

  it("retries 409 not_waiting and then succeeds", async () => {
    const { deps, fetchMock } = makeDeps({
      responses: [json(409, { result: "not_waiting" }), json(409, { result: "not_waiting" }), json(200, { result: "acked", tier: 1, channel: "web" })],
    });
    const res = await ackIncident(deps, { incidentId: "inc-1" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.parse(text(res)).result).toBe("acked");
  });

  it("stops after 5 retries (6 requests)", async () => {
    const responses = Array.from({ length: 10 }, () => json(409, { result: "not_waiting" }));
    const { deps, fetchMock } = makeDeps({ responses });
    const res = await ackIncident(deps, { incidentId: "inc-1" });
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(deps.sleep).toHaveBeenCalledTimes(5);
    expect(res.isError).toBe(true);
    expect(JSON.parse(text(res))).toMatchObject({ httpStatus: 409, result: "not_waiting" });
  });
});

describe("get_timeline", () => {
  it("sorts events by seq and drops phone and token attributes", async () => {
    ddbMock.on(GetCommand).resolves({
      Item: { pk: "inc-1", sk: "INCIDENT", status: "open", tierStage: 1, waitToken: "SECRET-TASK-TOKEN", calleePhone: "+15550100" },
    });
    ddbMock.on(QueryCommand).resolves({
      Items: [
        { pk: "inc-1", sk: "E#0003", seq: 3, type: "call_requested", at: "c", PhoneNumber: "+15550100" },
        { pk: "inc-1", sk: "E#0001", seq: 1, type: "opened", at: "a" },
        { pk: "inc-1", sk: "E#0002", seq: 2, type: "light_set", at: "b", detail: { taskToken: "x", lightLevel: 2 } },
      ],
    });
    const { deps } = makeDeps();
    const out = text(await getTimeline(deps, { incidentId: "inc-1" }));
    const parsed = JSON.parse(out);
    expect(parsed.events.map((e: any) => e.seq)).toEqual([1, 2, 3]);
    expect(parsed.incident).toEqual({ pk: "inc-1", sk: "INCIDENT", status: "open", tierStage: 1 });
    expect(parsed.events[1].detail).toEqual({ lightLevel: 2 });
    expect(out).not.toMatch(/SECRET-TASK-TOKEN|\+1555|phone|token/i);
    expect(ddbMock.commandCalls(QueryCommand)[0]!.args[0].input).toMatchObject({ ConsistentRead: true });
  });

  it("returns incident null when the item is missing", async () => {
    ddbMock.on(GetCommand).resolves({});
    ddbMock.on(QueryCommand).resolves({ Items: [] });
    const { deps } = makeDeps();
    expect(JSON.parse(text(await getTimeline(deps, { incidentId: "nope" })))).toEqual({ incident: null, events: [] });
  });
});

describe("config", () => {
  it("names the missing key in the tool error", async () => {
    const { ingest_url: _omit, ...rest } = OUTPUTS;
    const { deps, fetchMock } = makeDeps({ outputs: rest });
    const res = await triggerIncident(deps, {});
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("ingest_url");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("names the file when it is missing, without throwing at construction", () => {
    const load = fileOutputsLoader("/nonexistent/core.json");
    expect(() => load()).toThrow(ConfigError);
    expect(() => load()).toThrow("/nonexistent/core.json");
  });

  it("honours SIRENUS_OUTPUTS", () => {
    expect(outputsPath({ SIRENUS_OUTPUTS: "/tmp/x.json" })).toBe("/tmp/x.json");
  });
});

describe("call_mode gate (2.7)", () => {
  const { call_mode: _drop, ...withoutMode } = OUTPUTS;
  it.each([
    ["missing", withoutMode],
    ["unknown", { ...OUTPUTS, call_mode: "live" }],
    ["non-string", { ...OUTPUTS, call_mode: true }],
  ])("returns an error naming call_mode and sends no request when it is %s", async (_label, outputs) => {
    const { deps, fetchMock } = makeDeps({ outputs });
    const res = await triggerIncident(deps, { confirmRealCall: true });
    expect(res.isError).toBe(true);
    expect(text(res)).toContain("call_mode");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ddbMock.commandCalls(GetCommand)).toHaveLength(0);
  });
});

describe("trigger_incident inputs and events", () => {
  it("accepts level 1 and every event validates against the v0 schema with fresh ids", async () => {
    ddbMock.on(GetCommand).resolves({ Item: { openIncidentId: "inc-1" } });
    const { deps, fetchMock } = makeDeps();
    for (const level of [1, 2] as const) await triggerIncident(deps, { level, summary: "Checkout errors rising" });
    const events = [0, 1].map((i) => sentBody(fetchMock, i));
    expect(events.map((e) => e.level)).toEqual([1, 2]);
    for (const e of events) expect(validateEvent(e), JSON.stringify(validateEvent.errors)).toBe(true);
    expect(events[0].eventId).not.toBe(events[1].eventId);
    expect(events[0].dedupKey).not.toBe(events[1].dedupKey);
    expect(events[0].dedupKey).toMatch(/^manual:sirenus-mcp:/);
  });
});

describe("resolve_incident errors", () => {
  it("errors with the status and body when resolve does not answer 202", async () => {
    const { deps } = makeDeps({ responses: [json(500, { message: "boom" })] });
    const res = await resolveIncident(deps, { dedupKey: "manual:sirenus-mcp:abc" });
    expect(res.isError).toBe(true);
    expect(JSON.parse(text(res))).toMatchObject({ error: "resolve_rejected", httpStatus: 500, body: { message: "boom" } });
  });
});

describe("ack_incident details", () => {
  it("sends the chosen channel and does not retry other failures", async () => {
    const { deps, fetchMock } = makeDeps({ responses: [json(404, { result: "unknown_incident" })] });
    const res = await ackIncident(deps, { incidentId: "inc-1", channel: "phone" });
    expect(sentBody(fetchMock)).toEqual({ incidentId: "inc-1", channel: "phone" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.isError).toBe(true);
    expect(JSON.parse(text(res))).toMatchObject({ httpStatus: 404, result: "unknown_incident" });
  });
});

describe("signing (5.1)", () => {
  it("sends no request when signing fails, for every tool that posts", async () => {
    const { deps, fetchMock } = makeDeps();
    const failing: Deps = {
      ...deps,
      sign: async () => {
        throw Object.assign(new Error("secret detail AKIASECRET"), { name: "CredentialsProviderError" });
      },
    };
    const results = [
      await triggerIncident(failing, {}),
      await ackIncident(failing, { incidentId: "inc-1" }),
      await resolveIncident(failing, { dedupKey: "k" }),
    ];
    for (const r of results) {
      expect(r.isError).toBe(true);
      expect(JSON.parse(text(r)).error).toBe("credentials");
      expect(text(r)).not.toContain("AKIASECRET");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("every request that reaches fetch carries a signature", async () => {
    ddbMock.on(GetCommand).resolves({ Item: { openIncidentId: "inc-1" } });
    const { deps, fetchMock } = makeDeps({ responses: [json(202, {}), json(200, { result: "acked" }), json(202, {})] });
    await triggerIncident(deps, {});
    await ackIncident(deps, { incidentId: "inc-1" });
    await resolveIncident(deps, { dedupKey: "k" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls as any[]) expect(call[1].headers.authorization).toBe(SECRET_AUTH);
  });
});

describe("redaction (3.3, 5.2)", () => {
  it("leaves no attribute name with phone or token at any depth, in any case", async () => {
    ddbMock.on(GetCommand).resolves({
      Item: { pk: "inc-1", sk: "INCIDENT", roster: { onCall: [{ Phone: "+1555", name: "A" }] }, TASKTOKEN: "t" },
    });
    ddbMock.on(QueryCommand).resolves({ Items: [{ seq: 1, type: "x", detail: { list: [{ phone_number: "+1555", ok: 1 }] } }] });
    const { deps } = makeDeps();
    const out = JSON.parse(text(await getTimeline(deps, { incidentId: "inc-1" })));
    const names: string[] = [];
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (names.push(k), walk(x));
    };
    walk(out);
    expect(names.filter((n) => /phone|token/i.test(n))).toEqual([]);
    expect(JSON.stringify(out)).not.toContain("+1555");
  });

  it("returns events in seq order for any input order", async () => {
    for (let round = 0; round < 20; round++) {
      const seqs = Array.from({ length: 8 }, (_, i) => i + 1).sort(() => Math.random() - 0.5);
      ddbMock.reset();
      ddbMock.on(GetCommand).resolves({ Item: { pk: "inc-1", sk: "INCIDENT" } });
      ddbMock.on(QueryCommand).resolves({ Items: seqs.map((seq) => ({ seq, type: "x" })) });
      const { deps } = makeDeps();
      const out = JSON.parse(text(await getTimeline(deps, { incidentId: "inc-1" })));
      expect(out.events.map((e: any) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    }
  });
});
