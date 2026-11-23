// The publisher's own Incident item reader, see design.md "Failure handling".
// It owns a DynamoDB client with one attempt, so a slow read cannot use the whole deadline on SDK retries.
// The shared client in table.ts and the TableStore port in store.ts serve every M3 transaction and stay unchanged.
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, GetCommand } from "@aws-sdk/lib-dynamodb";
import { readTableName, type Env } from "./config.js";
import { incidentKey } from "./table.js";

/** Longest a single read may take, whatever time is left. */
export const READ_TIMEOUT_MS = 1000;

export interface LightReader {
  /**
   * One strongly consistent `GetItem` of the Incident item. The request is aborted after the smaller of
   * `READ_TIMEOUT_MS` and `timeLeftMs`. Throws when the read fails, is aborted, or no time is left.
   */
  getIncident(incidentId: string, timeLeftMs: number): Promise<Readonly<Record<string, unknown>> | undefined>;
}

export interface LightReaderOptions {
  readonly env?: Env;
  /** Injected in tests; the real client is built on first use. */
  readonly client?: Pick<DynamoDBDocumentClient, "send">;
}

function createSingleAttemptClient(): DynamoDBDocumentClient {
  return DynamoDBDocumentClient.from(new DynamoDBClient({ maxAttempts: 1 }), {
    marshallOptions: { removeUndefinedValues: true },
  });
}

/** Builds nothing at import or creation time, so no AWS configuration is needed until the first read. */
export function createLightReader(options: LightReaderOptions = {}): LightReader {
  const env = options.env ?? process.env;
  let client = options.client;
  return {
    async getIncident(incidentId, timeLeftMs) {
      if (!(timeLeftMs > 0)) throw new Error("no time left for the read");
      const tableName = readTableName(env);
      client ??= createSingleAttemptClient();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.min(READ_TIMEOUT_MS, timeLeftMs));
      try {
        const out = await client.send(
          new GetCommand({ TableName: tableName, Key: incidentKey(incidentId), ConsistentRead: true }),
          { abortSignal: controller.signal },
        );
        return out.Item;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
