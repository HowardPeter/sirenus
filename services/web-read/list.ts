// List reader (control-room-ui design "Read API": List, Page cap). Reads the `by-time` index newest
// first, filters by status here, and stops at `limit`, the end of the index, or the page cap.
import { QueryCommand, type DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { LIST_PARTITION, type IncidentStatus } from "../engine/table.js";

/** At most 5 index pages per list request (3.8). */
export const MAX_INDEX_PAGES = 5;

/** Opaque continuation key of the index; passed back unchanged. */
export type IndexPageKey = Readonly<Record<string, unknown>>;

export interface IndexPage {
  readonly items: readonly Readonly<Record<string, unknown>>[];
  /** Absent when the index has no more pages. */
  readonly nextKey?: IndexPageKey;
}

/**
 * One full DynamoDB page of the list index, newest first. The port has no page size argument, so a
 * caller cannot set a per-page item limit (3.10).
 */
export interface IncidentIndex {
  queryPage(startKey: IndexPageKey | undefined): Promise<IndexPage>;
}

export interface ListRequest {
  readonly status: IncidentStatus;
  /** Already validated, a whole number from 1 to 50 (3.3). */
  readonly limit: number;
}

export interface ListResult {
  /** Stored incident items, newest first, at most `limit`. */
  readonly items: readonly Readonly<Record<string, unknown>>[];
  /** Present and true only when the page cap was hit before `limit` and before the end (3.9). */
  readonly incomplete?: true;
}

export interface ListOptions {
  /** Page cap, default 5. Exposed for tests of the cap only. */
  readonly maxPages?: number;
}

const hasListAttributes = (item: Readonly<Record<string, unknown>>): boolean =>
  typeof item["listPk"] === "string" && typeof item["listSk"] === "string";

export async function listIncidents(
  index: IncidentIndex,
  request: ListRequest,
  options: ListOptions = {},
): Promise<ListResult> {
  const maxPages = options.maxPages ?? MAX_INDEX_PAGES;
  const found: Readonly<Record<string, unknown>>[] = [];
  let startKey: IndexPageKey | undefined;
  let pagesRead = 0;

  while (pagesRead < maxPages) {
    const page = await index.queryPage(startKey);
    pagesRead += 1;
    for (const item of page.items) {
      // Items without list attributes are never listed (3.4).
      if (!hasListAttributes(item) || item["status"] !== request.status) continue;
      found.push(item);
      if (found.length === request.limit) return { items: found };
    }
    if (page.nextKey === undefined) return { items: found };
    startKey = page.nextKey;
  }

  // Cap reached, fewer than `limit` found, and the index has more pages (3.9).
  return { items: found, incomplete: true };
}

/** DynamoDB implementation of the index port: one partition, descending sort key, no `Limit`. */
export function createDynamoIncidentIndex(
  client: DynamoDBDocumentClient,
  tableName: string,
  indexName: string,
): IncidentIndex {
  return {
    async queryPage(startKey) {
      const out = await client.send(
        new QueryCommand({
          TableName: tableName,
          IndexName: indexName,
          KeyConditionExpression: "#lp = :lp",
          ExpressionAttributeNames: { "#lp": "listPk" },
          ExpressionAttributeValues: { ":lp": LIST_PARTITION },
          ScanIndexForward: false,
          ...(startKey !== undefined && { ExclusiveStartKey: { ...startKey } }),
        }),
      );
      return {
        items: out.Items ?? [],
        ...(out.LastEvaluatedKey !== undefined && { nextKey: out.LastEvaluatedKey }),
      };
    },
  };
}
