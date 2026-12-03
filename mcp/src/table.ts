import { GetCommand, QueryCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";

export type Item = Record<string, unknown>;

const SENSITIVE_NAME = /phone|token/i;

/** Drops every attribute whose name contains `phone` or `token` (any case), at any depth. */
export function redact<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => redact(v)) as unknown as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [name, v] of Object.entries(value as Record<string, unknown>)) {
      if (!SENSITIVE_NAME.test(name)) out[name] = redact(v);
    }
    return out as T;
  }
  return value;
}

export async function getItem(
  db: DynamoDBDocumentClient,
  table: string,
  pk: string,
  sk: string,
): Promise<Item | undefined> {
  const res = await db.send(new GetCommand({ TableName: table, Key: { pk, sk }, ConsistentRead: true }));
  return res.Item as Item | undefined;
}

/** `openIncidentId` of the dedup lock item, if the incident has been opened. */
export async function openIncidentId(
  db: DynamoDBDocumentClient,
  table: string,
  dedupKey: string,
): Promise<string | undefined> {
  const lock = await getItem(db, table, `KEY#${dedupKey}`, "STATE");
  const id = lock?.["openIncidentId"];
  return typeof id === "string" ? id : undefined;
}

export interface Timeline {
  readonly incident: Item | null;
  readonly events: Item[];
}

function seqOf(item: Item): number {
  const seq = item["seq"];
  return typeof seq === "number" ? seq : Number.MAX_SAFE_INTEGER;
}

/** The incident item and its `E#` events sorted by `seq`, consistent reads, sensitive attributes dropped. */
export async function readTimeline(db: DynamoDBDocumentClient, table: string, incidentId: string): Promise<Timeline> {
  const incident = await getItem(db, table, incidentId, "INCIDENT");
  const events: Item[] = [];
  let startKey: Record<string, unknown> | undefined;
  do {
    const res = await db.send(
      new QueryCommand({
        TableName: table,
        ConsistentRead: true,
        KeyConditionExpression: "pk = :pk AND begins_with(sk, :p)",
        ExpressionAttributeValues: { ":pk": incidentId, ":p": "E#" },
        ...(startKey ? { ExclusiveStartKey: startKey } : {}),
      }),
    );
    events.push(...((res.Items ?? []) as Item[]));
    startKey = res.LastEvaluatedKey;
  } while (startKey);
  events.sort((a, b) => seqOf(a) - seqOf(b));
  return { incident: incident ? redact(incident) : null, events: events.map((e) => redact(e)) };
}
