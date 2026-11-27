// Unit tests of the Read API handler. Validates: Requirements 3.5, 4.1, 4.2, 4.3
import { describe, expect, it } from "vitest";
import { createWebReadHandler, type WebReadDeps } from "../../web-read/handler.js";

type Item = Readonly<Record<string, unknown>>;

const NOW = 1_700_000_000_000;

const closedItem: Item = {
  pk: "inc-1",
  sk: "META",
  status: "closed",
  level: 2,
  summary: "5xx burn rate",
  occurredAt: "2026-11-20T10:00:00.000Z",
  source: { kind: "cloudwatch-alarm", ref: "arn:aws:cloudwatch:us-east-1:111111111111:alarm:x" },
  lightLevel: 2,
  listPk: "INCIDENTS",
  listSk: "k1",
  waitToken: "secret-token",
  roster: [{ name: "A", phone: "+10000000000" }],
};

const timeline: Item[] = [
  { pk: "inc-1", sk: "E#000001", seq: 1, type: "opened", sourceOccurredAt: "2026-11-20T10:00:00.000Z" },
  { pk: "inc-1", sk: "E#000002", seq: 2, type: "closed", sourceOccurredAt: "2026-11-20T10:10:00.000Z" },
];

function makeDeps(overrides: Partial<WebReadDeps> = {}): WebReadDeps {
  return {
    index: { queryPage: async () => ({ items: [closedItem] }) },
    incidents: {
      getIncident: async (id) => (id === "inc-1" ? closedItem : undefined),
      queryTimeline: async () => timeline,
    },
    metrics: { getMany: async () => new Map(), put: async () => {} },
    now: () => NOW,
    ...overrides,
  };
}

const call = (deps: WebReadDeps, event: Record<string, unknown>) =>
  createWebReadHandler(deps)(event as never);

describe("web-read handler", () => {
  it("returns 404 for an unknown incident", async () => {
    const res = await call(makeDeps(), { routeKey: "GET /v0/incidents/{id}", pathParameters: { id: "nope" } });
    expect(res.statusCode).toBe(404);
  });

  it("carries serverTime on list and one-incident replies", async () => {
    const list = await call(makeDeps(), {
      routeKey: "GET /v0/incidents",
      queryStringParameters: { status: "closed" },
    });
    expect(JSON.parse(list.body as string).serverTime).toBe(NOW);
    const one = await call(makeDeps(), { routeKey: "GET /v0/incidents/{id}", pathParameters: { id: "inc-1" } });
    expect(JSON.parse(one.body as string).serverTime).toBe(NOW);
  });

  it("never returns a phone number, the wait token or the roster", async () => {
    const one = await call(makeDeps(), { routeKey: "GET /v0/incidents/{id}", pathParameters: { id: "inc-1" } });
    const list = await call(makeDeps(), {
      routeKey: "GET /v0/incidents",
      queryStringParameters: { status: "closed" },
    });
    for (const res of [one, list]) {
      expect(res.body).not.toContain("+10000000000");
      expect(res.body).not.toContain("secret-token");
      expect(res.body).not.toContain("roster");
    }
  });

  it("still returns the review value when the metrics store fails", async () => {
    const deps = makeDeps({
      metrics: {
        getMany: async () => {
          throw new Error("down");
        },
        put: async () => {
          throw new Error("down");
        },
      },
    });
    const res = await call(deps, { routeKey: "GET /v0/review", queryStringParameters: {} });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body as string);
    expect(body.incidents[0].metrics.mttrMs).toBe(600_000);
    expect(body.averages.mttrMs).toBe(600_000);
  });
});
