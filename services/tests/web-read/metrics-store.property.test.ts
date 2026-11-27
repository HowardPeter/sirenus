// Feature: control-room-ui, Property 2: A second review reads no timeline of a stored incident, returns equal values, and never stores an open incident
// **Validates: Requirements 5.7, 5.8, 5.9**
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { APIGatewayProxyEventV2 } from "aws-lambda";
import { LIST_PARTITION } from "../../engine/table.js";
import { computeMetrics, type IncidentMetrics } from "../../shared/metrics.js";
import {
  createWebReadHandler,
  METRICS_TTL_SECONDS,
  type IncidentReader,
  type MetricsStore,
} from "../../web-read/handler.js";
import type { IncidentIndex } from "../../web-read/list.js";
import { createFakeWebTable, type FakeWebTable } from "../support/fake-web-table.js";

type Item = Readonly<Record<string, unknown>>;

const NOW_MS = Date.UTC(2026, 5, 1);
const BASE_MS = Date.UTC(2026, 0, 1);
const iso = (ms: number): string => new Date(ms).toISOString();
const metKey = (id: string) => ({ pk: `MET#${id}`, sk: "MET" });

interface Spec {
  readonly id: string;
  readonly status: "open" | "closed";
  readonly ackOffset: number | null;
  readonly escalations: number;
  readonly closedAfter: number;
  readonly preStored: boolean;
}

const specsArb = fc
  .array(
    fc.record({
      status: fc.constantFrom<"open" | "closed">("open", "closed"),
      ackOffset: fc.option(fc.integer({ min: 0, max: 3_600_000 }), { nil: null }),
      escalations: fc.integer({ min: 0, max: 3 }),
      closedAfter: fc.integer({ min: 0, max: 7_200_000 }),
      preStored: fc.boolean(),
    }),
    { minLength: 0, maxLength: 30 },
  )
  .map((rows): Spec[] => rows.map((row, i) => ({ ...row, id: `inc-${i}` })));

function timelineOf(spec: Spec): Item[] {
  const events: Record<string, unknown>[] = [
    { type: "opened", at: iso(BASE_MS), sourceOccurredAt: iso(BASE_MS) },
  ];
  for (let i = 0; i < spec.escalations; i += 1) events.push({ type: "escalated", at: iso(BASE_MS), tier: 1 });
  if (spec.ackOffset !== null) {
    events.push({
      type: "acked", at: iso(BASE_MS + spec.ackOffset), tier: 1, name: "n", role: "r", channel: "web",
    });
  }
  if (spec.status === "closed") {
    events.push({ type: "closed", at: iso(BASE_MS + spec.closedAfter), sourceOccurredAt: iso(BASE_MS + spec.closedAfter) });
  }
  return events.map((event, i) => ({
    ...event,
    pk: spec.id,
    sk: `E#${String(i + 1).padStart(6, "0")}`,
    incidentId: spec.id,
    seq: i + 1,
  }));
}

const asMetrics = (item: Item): IncidentMetrics => {
  const { mttaMs, mttrMs, escalations, channel, tier } = item as unknown as IncidentMetrics;
  return { mttaMs, mttrMs, escalations, channel, tier };
};

function storeOver(table: FakeWebTable): MetricsStore {
  return {
    async getMany(ids) {
      const items = await table.batchGet(ids.map(metKey));
      return new Map(items.map((item) => [String(item.pk).slice("MET#".length), asMetrics(item)]));
    },
    async put(id, metrics, expiresAt) {
      await table.put({ ...metKey(id), ...metrics, expiresAt });
    },
  };
}

const reviewEvent = (limit: number): APIGatewayProxyEventV2 =>
  ({
    routeKey: "GET /v0/review",
    queryStringParameters: { limit: String(limit) },
  }) as unknown as APIGatewayProxyEventV2;

describe("Property 2: metrics store", () => {
  it("a second review reads no stored timeline, returns equal values and stores no open incident", async () => {
    await fc.assert(
      fc.asyncProperty(specsArb, fc.integer({ min: 1, max: 50 }), async (specs, limit) => {
        // Newest first, as the index serves them.
        const items: Item[] = specs.map((spec, i) => ({
          pk: spec.id,
          sk: "META",
          status: spec.status,
          listPk: LIST_PARTITION,
          listSk: `t${String(specs.length - i).padStart(6, "0")}`,
        }));
        const timelines = new Map(specs.map((spec) => [spec.id, timelineOf(spec)]));
        const table = createFakeWebTable();
        const shown = specs.filter((s) => s.status === "closed").slice(0, limit);
        // Some closed incidents already have a stored item, as from an earlier review.
        for (const spec of specs) {
          if (spec.preStored && spec.status === "closed") {
            await storeOver(table).put(
              spec.id,
              computeMetrics(timelines.get(spec.id) as never),
              Math.floor(NOW_MS / 1000) + METRICS_TTL_SECONDS,
            );
          }
        }

        const timelineReads: string[] = [];
        const incidents: IncidentReader = {
          getIncident: async (id) => items.find((item) => item["pk"] === id),
          queryTimeline: async (id) => {
            timelineReads.push(id);
            return timelines.get(id) ?? [];
          },
        };
        const index: IncidentIndex = { queryPage: async () => ({ items }) };
        const handler = createWebReadHandler({ index, incidents, metrics: storeOver(table), now: () => NOW_MS });

        const first = await handler(reviewEvent(limit));
        const readsFirst = [...timelineReads];
        timelineReads.length = 0;
        const second = await handler(reviewEvent(limit));

        // 5.8: the first review reads only returned incidents without a stored item.
        expect([...readsFirst].sort()).toEqual(
          shown.filter((s) => !s.preStored).map((s) => s.id).sort(),
        );
        // 5.9: the second review reads no timeline at all, and returns equal values.
        expect(timelineReads).toEqual([]);
        expect(second).toEqual(first);
        // 5.7: only closed incidents are stored, and each returned one is.
        const stored = table.all().map((item) => String(item.pk).slice("MET#".length));
        for (const spec of specs) {
          if (spec.status === "open") expect(stored).not.toContain(spec.id);
        }
        for (const spec of shown) expect(stored).toContain(spec.id);
      }),
      { numRuns: 100 },
    );
  });
});
