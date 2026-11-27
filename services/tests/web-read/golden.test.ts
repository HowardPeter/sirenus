// Golden wire replies of the list and review routes (control-room-wire-fix design "Golden files").
// The files capture the handler output; change them only with `vitest -u`. Validates: Requirements 2.13, 3.6
import { describe, expect, it } from "vitest";
import { createWebReadHandler, type WebReadDeps } from "../../web-read/handler.js";

type Item = Readonly<Record<string, unknown>>;

const NOW = 1_795_000_000_000;
const ARN = "arn:aws:cloudwatch:us-east-1:111111111111:alarm:golden";

const openWithLight: Item = {
  pk: "inc-open-1",
  sk: "META",
  status: "open",
  level: 2,
  summary: "5xx burn rate",
  occurredAt: "2026-11-20T10:00:00.000Z",
  source: { kind: "cloudwatch-alarm", ref: ARN },
  lightLevel: 2,
  listPk: "INCIDENTS",
  listSk: "k2",
};

const openNoLight: Item = {
  pk: "inc-open-2",
  sk: "META",
  status: "open",
  level: 3,
  summary: "p99 latency",
  occurredAt: "2026-11-20T09:00:00.000Z",
  source: { kind: "cloudwatch-alarm", ref: ARN },
  listPk: "INCIDENTS",
  listSk: "k1",
};

const closedAcked: Item = {
  pk: "inc-closed-1",
  sk: "META",
  status: "closed",
  level: 2,
  summary: "5xx burn rate",
  occurredAt: "2026-11-19T10:00:00.000Z",
  source: { kind: "cloudwatch-alarm", ref: ARN },
  lightLevel: 0,
  listPk: "INCIDENTS",
  listSk: "k4",
};

const closedNoAck: Item = {
  pk: "inc-closed-2",
  sk: "META",
  status: "closed",
  level: 3,
  summary: "p99 latency",
  occurredAt: "2026-11-18T10:00:00.000Z",
  source: { kind: "cloudwatch-alarm", ref: ARN },
  lightLevel: 0,
  listPk: "INCIDENTS",
  listSk: "k3",
};

const timelines: Record<string, Item[]> = {
  "inc-closed-1": [
    { seq: 1, type: "opened", sourceOccurredAt: "2026-11-19T10:00:00.000Z" },
    { seq: 2, type: "escalated" },
    { seq: 3, type: "acked", at: "2026-11-19T10:01:30.000Z", channel: "phone", tier: 2 },
    { seq: 4, type: "closed", sourceOccurredAt: "2026-11-19T10:10:00.000Z" },
  ],
  "inc-closed-2": [
    { seq: 1, type: "opened", sourceOccurredAt: "2026-11-18T10:00:00.000Z" },
    { seq: 2, type: "closed", sourceOccurredAt: "2026-11-18T10:05:00.000Z" },
  ],
};

const incidentWithDetails: Item = {
  pk: "inc-detail-1",
  sk: "META",
  status: "open",
  level: 3,
  summary: "5xx burn rate",
  occurredAt: "2026-11-21T10:00:00.000Z",
  source: { kind: "cloudwatch-alarm", ref: ARN },
  lightLevel: 3,
  details: { alarm: "golden", burnRate: 14.4, windows: ["5m", "1h"] },
  listPk: "INCIDENTS",
  listSk: "k5",
};

// Same fields as buildEventItem in services/engine/timeline.ts writes, so the web event check accepts them.
const detailTimeline: Item[] = [
  { pk: "inc-detail-1", sk: "E#000001", incidentId: "inc-detail-1", seq: 1, at: "2026-11-21T10:00:00.000Z", type: "opened", sourceOccurredAt: "2026-11-21T10:00:00.000Z" },
  { pk: "inc-detail-1", sk: "E#000002", incidentId: "inc-detail-1", seq: 2, at: "2026-11-21T10:00:05.000Z", type: "call_requested", tier: 1, name: "Ada", role: "primary" },
  { pk: "inc-detail-1", sk: "E#000003", incidentId: "inc-detail-1", seq: 3, at: "2026-11-21T10:02:05.000Z", type: "escalated", tier: 2 },
  { pk: "inc-detail-1", sk: "E#000004", incidentId: "inc-detail-1", seq: 4, at: "2026-11-21T10:03:00.000Z", type: "acked", channel: "phone", tier: 2, name: "Grace", role: "secondary" },
  { pk: "inc-detail-1", sk: "E#000005", incidentId: "inc-detail-1", seq: 5, at: "2026-11-21T10:10:00.000Z", type: "closed", sourceOccurredAt: "2026-11-21T10:10:00.000Z" },
];

function deps(items: Item[]): WebReadDeps {
  return {
    index: { queryPage: async () => ({ items }) },
    incidents: {
      getIncident: async (id) => items.find((i) => i["pk"] === id),
      queryTimeline: async (id) => (id === "inc-detail-1" ? detailTimeline : (timelines[id] ?? [])),
    },
    metrics: { getMany: async () => new Map(), put: async () => {} },
    now: () => NOW,
  };
}

async function body(items: Item[], event: Record<string, unknown>): Promise<string> {
  const res = await createWebReadHandler(deps(items))(event as never);
  expect(res.statusCode).toBe(200);
  return JSON.stringify(JSON.parse(res.body as string), null, 2) + "\n";
}

describe("web-read golden replies", () => {
  it("list: one incident with a light level and one without", async () => {
    const text = await body([openWithLight, openNoLight, closedAcked], {
      routeKey: "GET /v0/incidents",
      queryStringParameters: { status: "open" },
    });
    await expect(text).toMatchFileSnapshot("../golden/web-read-list.json");
  });

  it("review: one acked and one never acked closed incident, with averages", async () => {
    const text = await body([closedAcked, closedNoAck, openWithLight], {
      routeKey: "GET /v0/review",
      queryStringParameters: {},
    });
    await expect(text).toMatchFileSnapshot("../golden/web-read-review.json");
  });

  it("incident: one incident with details and a full timeline", async () => {
    const text = await body([incidentWithDetails], {
      routeKey: "GET /v0/incidents/{id}",
      pathParameters: { id: "inc-detail-1" },
    });
    await expect(text).toMatchFileSnapshot("../golden/web-read-incident.json");
  });

  it("review-empty: no closed incidents, null averages", async () => {
    const text = await body([openWithLight], { routeKey: "GET /v0/review", queryStringParameters: {} });
    await expect(text).toMatchFileSnapshot("../golden/web-read-review-empty.json");
  });
});
