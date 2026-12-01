// All drill table access: lock, day counter, run read and write (design: Data Models).
// Worker writes are conditional UpdateItem only; the API owns `endRequestedAt`.
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import type { RunRecord } from "./run.js";

/** The part of the document client used here; tests pass a fake table. */
export interface TableLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  send(command: any): Promise<any>;
}

export interface StoreCtx {
  client: TableLike;
  table: string;
}

/** Lock expiry: longest run plus margin (design: Lock expiry). */
export const LOCK_TTL_SECONDS = 15 * 60;
/** Day counter expiry (design: Lock expiry). */
export const DAY_TTL_SECONDS = 2 * 86400;
export const LIST_DEFAULT = 20;
export const LIST_MAX = 20;

const LOCK_KEY = { pk: "LOCK", sk: "ACTIVE" } as const;

export function createStoreCtx(env: NodeJS.ProcessEnv = process.env): StoreCtx {
  const table = env.DRILL_TABLE;
  if (!table) throw new Error("DRILL_TABLE is required");
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  return { client, table };
}

export function isConditionFailed(err: unknown): boolean {
  return (err as { name?: string } | null)?.name === "ConditionalCheckFailedException";
}

/** Run a conditional write: true if it applied, false if the condition failed. Other errors propagate. */
async function conditional(ctx: StoreCtx, command: unknown): Promise<boolean> {
  try {
    await ctx.client.send(command);
    return true;
  } catch (err) {
    if (isConditionFailed(err)) return false;
    throw err;
  }
}

const epoch = (d: Date): number => Math.floor(d.getTime() / 1000);

// ---------- lock ----------

export interface LockItem {
  runId: string;
  /** Epoch seconds. */
  expiresAt: number;
}

/**
 * Take the lock for `runId`. Allowed when no lock exists or the stored one has expired,
 * because TTL deletion can lag by up to two days (2.6, 2.8). False means `busy`.
 */
export function acquireLock(ctx: StoreCtx, runId: string, now: Date): Promise<boolean> {
  return conditional(
    ctx,
    new PutCommand({
      TableName: ctx.table,
      Item: { ...LOCK_KEY, runId, expiresAt: epoch(now) + LOCK_TTL_SECONDS },
      ConditionExpression: "attribute_not_exists(pk) OR #exp < :now",
      ExpressionAttributeNames: { "#exp": "expiresAt" },
      ExpressionAttributeValues: { ":now": epoch(now) },
    }),
  );
}

/** Delete the lock only if `runId` still holds it, so a late cleanup never frees a newer run's lock. */
export function releaseLock(ctx: StoreCtx, runId: string): Promise<boolean> {
  return conditional(
    ctx,
    new DeleteCommand({
      TableName: ctx.table,
      Key: LOCK_KEY,
      ConditionExpression: "#rid = :id",
      ExpressionAttributeNames: { "#rid": "runId" },
      ExpressionAttributeValues: { ":id": runId },
    }),
  );
}

/** The live lock, or null when none exists or it has expired. */
export async function getLiveLock(ctx: StoreCtx, now: Date): Promise<LockItem | null> {
  const out = await ctx.client.send(new GetCommand({ TableName: ctx.table, Key: LOCK_KEY, ConsistentRead: true }));
  const item = out.Item as LockItem | undefined;
  return item && item.expiresAt >= epoch(now) ? { runId: item.runId, expiresAt: item.expiresAt } : null;
}

// ---------- day counter ----------

export const dayKey = (now: Date): string => `DAY#${now.toISOString().slice(0, 10)}`;

/** Count one start for the UTC day, only while below `limit` (2.4). False means `daily_limit`. */
export function incrementDay(ctx: StoreCtx, now: Date, limit: number): Promise<boolean> {
  if (!(limit > 0)) return Promise.resolve(false);
  return conditional(
    ctx,
    new UpdateCommand({
      TableName: ctx.table,
      Key: { pk: dayKey(now), sk: "COUNT" },
      UpdateExpression: "SET #n = if_not_exists(#n, :zero) + :one, #exp = :exp",
      ConditionExpression: "attribute_not_exists(#n) OR #n < :limit",
      ExpressionAttributeNames: { "#n": "count", "#exp": "expiresAt" },
      ExpressionAttributeValues: {
        ":zero": 0,
        ":one": 1,
        ":limit": limit,
        ":exp": epoch(now) + DAY_TTL_SECONDS,
      },
    }),
  );
}

// ---------- runs ----------

/** Insert a new run. False if the id already exists. */
export function putRun(ctx: StoreCtx, run: RunRecord): Promise<boolean> {
  return conditional(
    ctx,
    new PutCommand({
      TableName: ctx.table,
      Item: run,
      ConditionExpression: "attribute_not_exists(sk)",
    }),
  );
}

export async function getRun(ctx: StoreCtx, runId: string): Promise<RunRecord | null> {
  const out = await ctx.client.send(
    new GetCommand({ TableName: ctx.table, Key: { pk: "RUN", sk: runId }, ConsistentRead: true }),
  );
  return (out.Item as RunRecord | undefined) ?? null;
}

/** Worker-owned attributes written by `saveRun`. Never `endRequestedAt` (API) or `endReason` (see below). */
const WORKER_FIELDS = [
  "phase",
  "phaseStartedAt",
  "faultStartedAt",
  "faultEndedAt",
  "endedAt",
  "experimentId",
  "expiresAt",
] as const;

/**
 * Write the worker's changes: `after`'s worker-owned fields, conditioned on the stored phase
 * still being `before.phase`. `endReason` is set with `if_not_exists`, so the first reason wins (6.6).
 * Returns false when the condition failed; that is not an error, the caller re-reads (5.6).
 */
export function saveRun(ctx: StoreCtx, before: RunRecord, after: RunRecord): Promise<boolean> {
  const names: Record<string, string> = { "#phase": "phase" };
  const values: Record<string, unknown> = { ":expected": before.phase };
  const sets: string[] = [];
  for (const f of WORKER_FIELDS) {
    if (after[f] === undefined) continue;
    names[`#${f}`] = f;
    values[`:${f}`] = after[f];
    sets.push(`#${f} = :${f}`);
  }
  let condition = "#phase = :expected";
  if (after.failure !== undefined && after.endReason !== undefined) {
    // Reason and failure are written together, and only while no reason exists, so a run that
    // already ended (`ended`, or `failed` from FIS state `failed`) never gets a failure (6.6, 6.10).
    names["#endReason"] = "endReason";
    names["#failure"] = "failure";
    values[":endReason"] = after.endReason;
    values[":failure"] = after.failure;
    sets.push("#endReason = :endReason", "#failure = :failure");
    condition = "#phase = :expected AND attribute_not_exists(#endReason)";
  } else if (after.endReason !== undefined) {
    names["#endReason"] = "endReason";
    values[":endReason"] = after.endReason;
    sets.push("#endReason = if_not_exists(#endReason, :endReason)");
  }
  return conditional(
    ctx,
    new UpdateCommand({
      TableName: ctx.table,
      Key: { pk: "RUN", sk: before.sk },
      UpdateExpression: `SET ${sets.join(", ")}`,
      ConditionExpression: condition,
      ExpressionAttributeNames: names,
      ExpressionAttributeValues: values,
    }),
  );
}

/** Write `settledAt` once. False when it was already set (or the run is gone). */
export function markSettled(ctx: StoreCtx, runId: string, now: Date): Promise<boolean> {
  return conditional(
    ctx,
    new UpdateCommand({
      TableName: ctx.table,
      Key: { pk: "RUN", sk: runId },
      UpdateExpression: "SET #s = :t",
      ConditionExpression: "attribute_exists(sk) AND attribute_not_exists(#s)",
      ExpressionAttributeNames: { "#s": "settledAt" },
      ExpressionAttributeValues: { ":t": now.toISOString() },
    }),
  );
}

export type EndRequestOutcome =
  | { outcome: "accepted" | "unchanged"; run: RunRecord }
  | { outcome: "not_found" };

/**
 * Record End fault, only in `warming` or `injecting` and only once (5.1, 5.3). In any other
 * state the run is returned unchanged; an unknown id is `not_found` (5.4).
 */
export async function requestEnd(ctx: StoreCtx, runId: string, now: Date): Promise<EndRequestOutcome> {
  const applied = await conditional(
    ctx,
    new UpdateCommand({
      TableName: ctx.table,
      Key: { pk: "RUN", sk: runId },
      UpdateExpression: "SET #req = :t",
      ConditionExpression: "attribute_exists(sk) AND #phase IN (:w, :i) AND attribute_not_exists(#req)",
      ExpressionAttributeNames: { "#req": "endRequestedAt", "#phase": "phase" },
      ExpressionAttributeValues: { ":t": now.toISOString(), ":w": "warming", ":i": "injecting" },
    }),
  );
  const run = await getRun(ctx, runId);
  if (!run) return { outcome: "not_found" };
  return { outcome: applied ? "accepted" : "unchanged", run };
}

/**
 * Newest runs first, with the active run (named by a live lock) in front (7.4, 7.5).
 * `limit` is clamped to 1..20 and a bad value falls back to 20; it is never an error.
 */
export async function listRuns(ctx: StoreCtx, now: Date, limit?: number): Promise<RunRecord[]> {
  const n = Number.isFinite(limit) ? Math.min(LIST_MAX, Math.max(1, Math.trunc(limit as number))) : LIST_DEFAULT;
  const lock = await getLiveLock(ctx, now);
  const active = lock ? await getRun(ctx, lock.runId) : null;
  const out = await ctx.client.send(
    new QueryCommand({
      TableName: ctx.table,
      KeyConditionExpression: "pk = :pk",
      ExpressionAttributeValues: { ":pk": "RUN" },
      ScanIndexForward: false,
      Limit: n + 1,
    }),
  );
  const rest = ((out.Items ?? []) as RunRecord[]).filter((r) => r.sk !== active?.sk);
  return (active ? [active, ...rest] : rest).slice(0, n);
}
