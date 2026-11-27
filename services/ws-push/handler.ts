// Table-stream push to the control room, see design.md "Realtime" (9.3 to 9.6).
// One connection query per batch; each connection gets the batch events in stream order; connections run
// concurrently. Only inserts of `E#` items are sent, and records older than 60 s are dropped.
import type { DynamoDBBatchResponse, DynamoDBRecord, DynamoDBStreamEvent } from "aws-lambda";
import { TIMELINE_PREFIX } from "../engine/table";
import { logError, logInfo, logWarn } from "../shared/log";
import { projectTimelineEvent } from "../shared/web-projection";

/** A record older than this is dropped: a late timeline event is refetched by the browser (product behaviour). */
export const STALE_AFTER_MS = 60_000;

export interface PushConnectionStore {
  /** All stored connection ids, from one Query on `pk = CONN` (all pages). */
  list(): Promise<string[]>;
  delete(connectionId: string): Promise<void>;
}

export interface WsSender {
  /** Rejects with an error carrying `$metadata.httpStatusCode` (410 when the connection is gone). */
  postToConnection(input: { ConnectionId: string; Data: string }): Promise<unknown>;
}

export interface WsPushDeps {
  readonly connections: PushConnectionStore;
  readonly sender: WsSender;
  /** Turns a DynamoDB-JSON stream image into a plain item. */
  readonly unmarshall: (image: Record<string, unknown>) => Record<string, unknown>;
  /** Epoch milliseconds; injectable for tests. */
  readonly now?: () => number;
}

function statusCodeOf(err: unknown): number | undefined {
  const status = (err as { $metadata?: { httpStatusCode?: unknown } } | null)?.$metadata?.httpStatusCode;
  if (typeof status === "number") return status;
  return (err as { name?: unknown } | null)?.name === "GoneException" ? 410 : undefined;
}

function errorName(err: unknown): string {
  return err instanceof Error && err.name ? err.name : "UnknownError";
}

/** The Timeline_Event of a record, or undefined when the record must send nothing (9.6, stale drop). */
function eventOf(record: DynamoDBRecord, deps: WsPushDeps, nowMs: number): Record<string, unknown> | undefined {
  if (record.eventName !== "INSERT") return undefined;
  const sk = record.dynamodb?.Keys?.sk;
  if (sk === undefined || typeof (sk as { S?: unknown }).S !== "string") return undefined;
  if (!(sk as { S: string }).S.startsWith(TIMELINE_PREFIX)) return undefined;
  const image = record.dynamodb?.NewImage;
  if (image === undefined) return undefined;
  const createdAt = record.dynamodb?.ApproximateCreationDateTime;
  if (typeof createdAt === "number" && nowMs - createdAt * 1000 > STALE_AFTER_MS) return undefined;
  return projectTimelineEvent(deps.unmarshall(image as Record<string, unknown>));
}

export function createWsPushHandler(deps: WsPushDeps): (event: DynamoDBStreamEvent) => Promise<DynamoDBBatchResponse> {
  const now = deps.now ?? Date.now;

  async function sendTo(connectionId: string, messages: readonly string[]): Promise<void> {
    for (const Data of messages) {
      try {
        await deps.sender.postToConnection({ ConnectionId: connectionId, Data });
      } catch (err) {
        const statusCode = statusCodeOf(err);
        if (statusCode === 410) {
          try {
            await deps.connections.delete(connectionId);
            logInfo("ws_push_gone", { connectionId });
          } catch (delErr) {
            logWarn("ws_push_failed", { connectionId, step: "delete", errorName: errorName(delErr) });
          }
        } else {
          logWarn("ws_push_failed", { connectionId, statusCode, errorName: errorName(err) });
        }
        // Later events would arrive with a gap; the browser refetches on a gap (10.2).
        return;
      }
    }
  }

  return async (event) => {
    try {
      const nowMs = now();
      const messages: string[] = [];
      for (const record of event.Records ?? []) {
        const timelineEvent = eventOf(record, deps, nowMs);
        if (timelineEvent !== undefined) {
          messages.push(JSON.stringify({ kind: "timeline", event: timelineEvent }));
        }
      }
      if (messages.length === 0) return { batchItemFailures: [] };

      const connectionIds = await deps.connections.list();
      await Promise.all(connectionIds.map((id) => sendTo(id, messages)));
      logInfo("ws_push_sent", { connections: connectionIds.length, events: messages.length });
    } catch (err) {
      // A batch that cannot start is not retried: the events would be stale by then and the browser refetches.
      logError("ws_push_batch_failed", { errorName: errorName(err) });
    }
    return { batchItemFailures: [] };
  };
}
