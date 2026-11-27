import { GetCommand, PutCommand, QueryCommand } from "@aws-sdk/lib-dynamodb";
import { readTableName } from "../engine/config";
import { createDocumentClient, incidentKey, TIMELINE_PREFIX } from "../engine/table";
import { getContextClients } from "./clients";
import { readCloudTrail } from "./cloudtrail-reader";
import { createWebContextHandler, DEFAULT_WINDOW_MINUTES, type WebContextDeps } from "./handler";
import { readLogs } from "./logs-reader";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`missing configuration: ${name}`);
  return value;
}

const cacheKey = (incidentId: string) => ({ pk: `CTX#${incidentId}`, sk: "CTX" });

function windowMinutes(): number {
  const raw = process.env["CONTEXT_WINDOW_MINUTES"];
  const value = raw === undefined || raw === "" ? DEFAULT_WINDOW_MINUTES : Number(raw);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_WINDOW_MINUTES;
}

/** Built on first use so importing this module needs no AWS configuration. */
let deps: Pick<WebContextDeps, "incidents" | "cache"> | undefined;
function getDeps(): Pick<WebContextDeps, "incidents" | "cache"> {
  if (deps === undefined) {
    const client = createDocumentClient();
    const tableName = readTableName();
    const webTable = requireEnv("WEB_TABLE_NAME");
    deps = {
      incidents: {
        async getIncident(incidentId) {
          const out = await client.send(new GetCommand({ TableName: tableName, Key: incidentKey(incidentId) }));
          return out.Item;
        },
        async getLastEvent(incidentId) {
          // The closed event is the last item of the timeline: one backward Query with limit 1.
          const out = await client.send(
            new QueryCommand({
              TableName: tableName,
              KeyConditionExpression: "pk = :pk AND begins_with(sk, :prefix)",
              ExpressionAttributeValues: { ":pk": incidentId, ":prefix": TIMELINE_PREFIX },
              ScanIndexForward: false,
              Limit: 1,
            }),
          );
          return out.Items?.[0];
        },
      },
      cache: {
        async get(incidentId) {
          const out = await client.send(new GetCommand({ TableName: webTable, Key: cacheKey(incidentId) }));
          const { reply, fetchedAt } = out.Item ?? {};
          // The table TTL can lag by hours; freshness is decided in the handler from `fetchedAt`.
          if (typeof fetchedAt !== "number" || typeof reply !== "object" || reply === null) return undefined;
          return { reply: reply as Record<string, unknown>, fetchedAt };
        },
        async put(incidentId, item, expiresAt) {
          await client.send(
            new PutCommand({
              TableName: webTable,
              Item: { ...cacheKey(incidentId), reply: item.reply, fetchedAt: item.fetchedAt, expiresAt },
            }),
          );
        },
      },
    };
  }
  return deps;
}

export const handler = createWebContextHandler({
  incidents: {
    getIncident: (id) => getDeps().incidents.getIncident(id),
    getLastEvent: (id) => getDeps().incidents.getLastEvent(id),
  },
  cache: {
    get: (id) => getDeps().cache.get(id),
    put: (id, item, expiresAt) => getDeps().cache.put(id, item, expiresAt),
  },
  getClients: getContextClients,
  readLogs,
  readCloudTrail,
  windowMinutes: windowMinutes(),
});
