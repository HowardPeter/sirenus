import { BatchGetCommand, GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { readTableName } from "../engine/config";
import type { IncidentMetrics } from "../shared/metrics";
import { createDocumentClient, incidentKey, TIMELINE_PREFIX } from "../engine/table";
import { createWebReadHandler, type WebReadDeps } from "./handler";
import { createDynamoIncidentIndex } from "./list";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`missing configuration: ${name}`);
  return value;
}

const METRICS_PREFIX = "MET#";
const metricsKey = (incidentId: string) => ({ pk: `${METRICS_PREFIX}${incidentId}`, sk: "MET" });

function parseStored(item: Record<string, unknown>, nowSeconds: number): IncidentMetrics | undefined {
  // The table TTL can lag by hours, so expiry is checked here.
  const { expiresAt, mttaMs, mttrMs, escalations, channel, tier } = item;
  if (typeof expiresAt !== "number" || expiresAt <= nowSeconds) return undefined;
  const numOrNull = (v: unknown) => v === null || typeof v === "number";
  if (!numOrNull(mttaMs) || !numOrNull(mttrMs) || typeof escalations !== "number") return undefined;
  if (channel !== null && channel !== "web" && channel !== "phone") return undefined;
  if (tier !== null && tier !== 1 && tier !== 2) return undefined;
  return { mttaMs, mttrMs, escalations, channel, tier } as IncidentMetrics;
}

/** Built on first use so importing this module needs no AWS configuration. */
let deps: WebReadDeps | undefined;
function getDeps(): WebReadDeps {
  if (deps === undefined) {
    const client = createDocumentClient();
    const tableName = readTableName();
    const webTable = requireEnv("WEB_TABLE_NAME");
    deps = {
      index: createDynamoIncidentIndex(client, tableName, requireEnv("INDEX_NAME")),
      incidents: {
        async getIncident(incidentId) {
          const out = await client.send(new GetCommand({ TableName: tableName, Key: incidentKey(incidentId) }));
          return out.Item;
        },
        async queryTimeline(incidentId) {
          const items: Record<string, unknown>[] = [];
          let startKey: Record<string, unknown> | undefined;
          do {
            const out = await client.send(
              new QueryCommand({
                TableName: tableName,
                KeyConditionExpression: "pk = :pk AND begins_with(sk, :prefix)",
                ExpressionAttributeValues: { ":pk": incidentId, ":prefix": TIMELINE_PREFIX },
                ScanIndexForward: true,
                ...(startKey !== undefined && { ExclusiveStartKey: startKey }),
              }),
            );
            items.push(...(out.Items ?? []));
            startKey = out.LastEvaluatedKey;
          } while (startKey !== undefined);
          return items;
        },
      },
      metrics: {
        async getMany(incidentIds) {
          const found = new Map<string, IncidentMetrics>();
          if (incidentIds.length === 0) return found;
          const nowSeconds = Math.floor(Date.now() / 1000);
          let keys: Record<string, unknown>[] = incidentIds.map(metricsKey);
          // One batch read per review; unprocessed keys are retried a few times.
          for (let attempt = 0; attempt < 3 && keys.length > 0; attempt += 1) {
            const out = await client.send(new BatchGetCommand({ RequestItems: { [webTable]: { Keys: keys } } }));
            for (const item of out.Responses?.[webTable] ?? []) {
              const metrics = parseStored(item, nowSeconds);
              if (metrics !== undefined) found.set(String(item["pk"]).slice(METRICS_PREFIX.length), metrics);
            }
            keys = out.UnprocessedKeys?.[webTable]?.Keys ?? [];
          }
          return found;
        },
        async put(incidentId, metrics, expiresAt) {
          await client.send(
            new PutCommand({
              TableName: webTable,
              Item: { ...metricsKey(incidentId), ...metrics, expiresAt },
            }),
          );
        },
      },
    };
  }
  return deps;
}

export const handler = createWebReadHandler({
  index: { queryPage: (startKey) => getDeps().index.queryPage(startKey) },
  incidents: {
    getIncident: (id) => getDeps().incidents.getIncident(id),
    queryTimeline: (id) => getDeps().incidents.queryTimeline(id),
  },
  metrics: {
    getMany: (ids) => getDeps().metrics.getMany(ids),
    put: (id, metrics, expiresAt) => getDeps().metrics.put(id, metrics, expiresAt),
  },
});
