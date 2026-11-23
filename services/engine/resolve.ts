// Resolve path, see design.md "Resolve path" and "Light effect" (2.4, 2.5, 2.7, 6.1 to 6.6).
import type { ResolveIncidentEvent } from "../../contracts/incident-event/v0/types";
import { logInfo, logWarn } from "../shared/log";
import { applyLightEffect, type LightEffectInput } from "./light-effect.js";
import { isTransactionCancelled, type TableStore, type TxOp } from "./store.js";
import { dedupLockKey, incidentKey } from "./table.js";
import { buildEventItem, buildStepMarker } from "./timeline.js";

/** The one Step Functions call the resolve path needs. The real client is wrapped by the caller. */
export interface ExecutionStopper {
  stopExecution(executionArn: string): Promise<void>;
}

export type ResolveOutcome =
  /** The incident was closed by this call. */
  | { readonly outcome: "closed"; readonly incidentId: string }
  /** No open incident for the key (2.7), or it was already closed (6.5). */
  | { readonly outcome: "none_open" }
  /** The resolve is older than the open incident's `occurredAt`; the incident stays open (2.4, 6.6). */
  | { readonly outcome: "stale"; readonly incidentId: string };

export interface ResolveDeps {
  readonly store: TableStore;
  readonly executions: ExecutionStopper;
  readonly stateMachineArn: string;
  readonly now?: () => Date;
  readonly applyLight?: (input: LightEffectInput) => Promise<void>;
  readonly maxAttempts?: number;
  readonly retryDelayMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RETRY_DELAY_MS = 25;

export class ResolveConflictError extends Error {
  override readonly name = "ResolveConflictError";
  constructor(readonly step: string, readonly attempts: number) {
    super(`${step} still conflicting after ${attempts} attempts`);
  }
}

/** `arn:...:stateMachine:NAME` + incident id gives `arn:...:execution:NAME:ID`. */
export function executionArnFor(stateMachineArn: string, incidentId: string): string {
  const marker = ":stateMachine:";
  const at = stateMachineArn.lastIndexOf(marker);
  if (at < 0) throw new Error("not a state machine ARN");
  const prefix = stateMachineArn.slice(0, at);
  const name = stateMachineArn.slice(at + marker.length);
  return `${prefix}:execution:${name}:${incidentId}`;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function isMissingExecution(error: unknown): boolean {
  return error instanceof Error && error.name === "ExecutionDoesNotExist";
}

/** A finished or missing execution is a no-op (6.4). */
async function stopExecution(deps: ResolveDeps, incidentId: string): Promise<void> {
  try {
    await deps.executions.stopExecution(executionArnFor(deps.stateMachineArn, incidentId));
  } catch (error) {
    if (!isMissingExecution(error)) throw error;
  }
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Records the resolve time on the KEY# item as a monotonic maximum (2.5). */
async function recordLastResolve(
  deps: ResolveDeps,
  dedupKey: string,
  occurredMs: number,
  eventId: string,
): Promise<void> {
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const sleep = deps.sleep ?? defaultSleep;
  const key = dedupLockKey(dedupKey);
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const lock = await deps.store.getItem(key);
    const recorded = num(lock?.["lastResolveMs"]);
    if (recorded !== undefined && recorded >= occurredMs) return;
    try {
      await deps.store.transactWrite([
        {
          kind: "update",
          key,
          set: { lastResolveMs: occurredMs },
          when: [
            recorded === undefined
              ? { kind: "attrNotExists", attr: "lastResolveMs" }
              : { kind: "attrEquals", attr: "lastResolveMs", value: recorded },
          ],
        },
      ]);
      return;
    } catch (error) {
      if (!isTransactionCancelled(error)) throw error;
      if (attempt === maxAttempts) throw new ResolveConflictError("last_resolve", attempt);
      logWarn("timeline_write_retry", { eventId, step: "last_resolve", attempt });
      await sleep(deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
    }
  }
}

/**
 * Processes one resolve Incident_Event. Records the last resolve time, applies the ordering guard, then
 * closes in ONE transaction: `light_set` 0, `closed`, incident closed, dedupKey lock freed, all only while
 * the incident is still open and its counter is the one read. Then the light effect and StopExecution.
 */
export async function resolveIncident(deps: ResolveDeps, event: ResolveIncidentEvent): Promise<ResolveOutcome> {
  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const maxAttempts = deps.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const sleep = deps.sleep ?? defaultSleep;
  const occurredMs = Date.parse(event.occurredAt);
  const lockKey = dedupLockKey(event.dedupKey);

  await recordLastResolve(deps, event.dedupKey, occurredMs, event.eventId);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const lock = await store.getItem(lockKey);
    const incidentId = lock?.["openIncidentId"];
    if (typeof incidentId !== "string") {
      // Recovery: a close that committed but whose StopExecution failed is finished by the retry.
      const latest = lock?.["latestIncidentId"];
      if (typeof latest === "string") {
        const prior = await store.getItem(incidentKey(latest));
        if (prior?.["status"] === "closed") await stopExecution(deps, latest);
      }
      logInfo("resolve_ignored", { eventId: event.eventId, reason: "none_open" });
      return { outcome: "none_open" };
    }

    const incident = await store.getItem(incidentKey(incidentId));
    if (incident === undefined || incident["status"] !== "open") {
      logInfo("resolve_ignored", { eventId: event.eventId, incidentId, reason: "none_open" });
      return { outcome: "none_open" };
    }
    const openMs = num(lock?.["openOccurredAtMs"]);
    if (openMs !== undefined && occurredMs < openMs) {
      logInfo("resolve_ignored", { eventId: event.eventId, incidentId, reason: "stale" });
      return { outcome: "stale", incidentId };
    }
    const counter = num(incident["seqCounter"]);
    if (counter === undefined) throw new Error("incident item has no sequence counter");

    const at = now();
    const lightSeq = counter + 1;
    const closedSeq = counter + 2;
    const ops: TxOp[] = [
      {
        kind: "update",
        key: incidentKey(incidentId),
        add: { seqCounter: 2 },
        set: { status: "closed", level: 0, lightLevel: 0 },
        remove: ["waitToken"],
        when: [
          { kind: "attrEquals", attr: "status", value: "open" },
          { kind: "attrEquals", attr: "seqCounter", value: counter },
        ],
      },
      {
        kind: "put",
        item: buildEventItem(incidentId, lightSeq, { type: "light_set", lightLevel: 0 }, at),
        when: [{ kind: "itemNotExists" }],
      },
      {
        kind: "put",
        item: buildEventItem(incidentId, closedSeq, { type: "closed", sourceOccurredAt: event.occurredAt }, at),
        when: [{ kind: "itemNotExists" }],
      },
      { kind: "put", item: buildStepMarker(incidentId, "light_set:0", lightSeq), when: [{ kind: "itemNotExists" }] },
      { kind: "put", item: buildStepMarker(incidentId, "closed", closedSeq), when: [{ kind: "itemNotExists" }] },
      {
        kind: "update",
        key: lockKey,
        remove: ["openIncidentId", "openOccurredAtMs"],
        when: [{ kind: "attrEquals", attr: "openIncidentId", value: incidentId }],
      },
    ];
    try {
      await store.transactWrite(ops);
    } catch (error) {
      if (!isTransactionCancelled(error)) throw error;
      // A concurrent writer won. The next pass re-reads: closed means nothing left to do (6.5).
      if (attempt === maxAttempts) throw new ResolveConflictError("close", attempt);
      logWarn("timeline_write_retry", { eventId: event.eventId, incidentId, step: "close", attempt });
      await sleep(deps.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS);
      continue;
    }

    logInfo("incident_closed", { eventId: event.eventId, incidentId });
    await (deps.applyLight ?? applyLightEffect)({ incidentId, lightLevel: 0 });
    await stopExecution(deps, incidentId);
    return { outcome: "closed", incidentId };
  }
  throw new ResolveConflictError("close", maxAttempts);
}
