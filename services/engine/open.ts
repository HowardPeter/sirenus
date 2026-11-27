// Open path, see design.md "Open path" (1.1, 1.2, 1.4, 1.6, 2.1 to 2.3, 2.6, 2.8, 2.9, 3.1 to 3.3, 3.5, 4.7).
import { randomBytes } from "node:crypto";
import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import type { IncidentSource, OpenIncidentEvent } from "../../contracts/incident-event/v0/types";
import { logError, logInfo, logWarn } from "../shared/log";
import { readTierWaits, type Env } from "./config.js";
import { isTransactionCancelled, type TableStore, type TxOp } from "./store.js";
import {
  LIST_PARTITION,
  buildEventGuardItem,
  buildListSk,
  dedupLockKey,
  eventGuardKey,
  incidentKey,
  type DedupLockItem,
  type EventGuardItem,
} from "./table.js";
import { buildEventItem, buildStepMarker } from "./timeline.js";

/** Input of one Workflow execution: the incident id and both Tier_Waits (4.6). */
export interface WorkflowInput {
  readonly incidentId: string;
  readonly tier1WaitSeconds: number;
  readonly tier2WaitSeconds: number;
}

export interface StartExecutionParams {
  readonly stateMachineArn: string;
  /** The incident id, so a second start for the same incident cannot create a second execution (3.5). */
  readonly name: string;
  /** JSON text of a WorkflowInput. */
  readonly input: string;
}

/** Narrow port over Step Functions StartExecution. */
export interface ExecutionStarter {
  startExecution(params: StartExecutionParams): Promise<unknown>;
}

/** Wraps a Step Functions client as an ExecutionStarter. */
export function createSfnStarter(client: SFNClient = new SFNClient({})): ExecutionStarter {
  return { startExecution: (params) => client.send(new StartExecutionCommand(params)) };
}

export interface OpenDeps {
  readonly store: TableStore;
  readonly starter: ExecutionStarter;
  readonly stateMachineArn: string;
  readonly env?: Env;
  readonly now?: () => Date;
  readonly newIncidentId?: () => string;
}

export type OpenOutcome =
  | "created"
  /** The incident existed without a started execution; it was started now (2.9). */
  | "recovered"
  | "duplicate"
  | "level1_ignored"
  | "late_ignored";

const INCIDENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,80}$/;

/** Details budget in bytes: `details` is dropped when the UTF-8 size of its JSON text is greater (design "Fix Implementation"). */
const DETAILS_BUDGET_BYTES = 16384;

/** Time-sortable and unique: base-36 millisecond clock, then 80 random bits. Far below 80 characters (1.2). */
export function newIncidentId(now: Date = new Date()): string {
  return `inc-${now.getTime().toString(36).padStart(9, "0")}-${randomBytes(10).toString("hex")}`;
}

function toEpochMs(occurredAt: string): number {
  const ms = Date.parse(occurredAt);
  if (Number.isNaN(ms)) throw new Error("occurredAt is not a valid time");
  return ms;
}

async function step<T>(name: string, incidentId: string | undefined, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    logError("engine_step_failed", { step: name, ...(incidentId !== undefined && { incidentId }) });
    throw error;
  }
}

/** Opens one incident for a level 2 open event, or recovers one without a started execution. Throws to make `accept` fail. */
export async function openIncident(deps: OpenDeps, event: OpenIncidentEvent): Promise<OpenOutcome> {
  if (event.level === 1) {
    logInfo("incident_level1_ignored", { eventId: event.eventId });
    return "level1_ignored";
  }

  const waits = readTierWaits(deps.env ?? process.env);
  if (!waits.ok) {
    logError("engine_step_failed", { step: "open_config", variable: waits.variable });
    throw new Error(`invalid configuration: ${waits.variable}`);
  }

  const { store } = deps;
  const now = deps.now ?? (() => new Date());
  const occurredAtMs = toEpochMs(event.occurredAt);
  const lockKey = dedupLockKey(event.dedupKey);

  const lock = (await step("open_read", undefined, () => store.getItem(lockKey))) as DedupLockItem | undefined;
  if (lock?.lastResolveMs !== undefined && occurredAtMs < lock.lastResolveMs) {
    logInfo("incident_late_open_ignored", { eventId: event.eventId });
    return "late_ignored";
  }

  const incidentId = (deps.newIncidentId ?? (() => newIncidentId(now())))();
  if (!INCIDENT_ID_PATTERN.test(incidentId)) throw new Error("generated incident id is invalid");

  // Decided before the transaction; the drop is logged only once the incident exists.
  let storedDetails: Record<string, unknown> | undefined;
  let droppedBytes: number | undefined;
  if (event.details !== undefined) {
    const bytes = Buffer.byteLength(JSON.stringify(event.details), "utf8");
    if (bytes > DETAILS_BUDGET_BYTES) droppedBytes = bytes;
    else storedDetails = event.details;
  }

  // The lock conditions pin the state just read: no open incident and the same last-resolve time.
  const lockCondition = [
    { kind: "attrNotExists", attr: "openIncidentId" } as const,
    lock?.lastResolveMs === undefined
      ? ({ kind: "attrNotExists", attr: "lastResolveMs" } as const)
      : ({ kind: "attrEquals", attr: "lastResolveMs", value: lock.lastResolveMs } as const),
  ];
  const at = now();
  const ops: TxOp[] = [
    {
      kind: "put",
      item: {
        ...incidentKey(incidentId),
        status: "open",
        level: event.level,
        tierStage: "tier1",
        seqCounter: 1,
        started: false,
        eventId: event.eventId,
        dedupKey: event.dedupKey,
        occurredAt: event.occurredAt,
        summary: event.summary,
        source: { kind: event.source.kind, ref: event.source.ref } satisfies IncidentSource,
        ...(storedDetails !== undefined && { details: storedDetails }),
        listPk: LIST_PARTITION,
        listSk: buildListSk(occurredAtMs, incidentId),
      },
      when: [{ kind: "itemNotExists" }],
    },
    {
      kind: "put",
      item: buildEventItem(incidentId, 1, { type: "opened", sourceOccurredAt: event.occurredAt }, at),
      when: [{ kind: "itemNotExists" }],
    },
    { kind: "put", item: buildStepMarker(incidentId, "opened", 1), when: [{ kind: "itemNotExists" }] },
    {
      kind: "put",
      item: { ...buildEventGuardItem(event.eventId, incidentId, at) },
      when: [{ kind: "itemNotExists" }],
    },
    {
      kind: "update",
      key: lockKey,
      set: { openIncidentId: incidentId, openOccurredAtMs: occurredAtMs, latestIncidentId: incidentId },
      when: lockCondition,
    },
  ];

  let created = false;
  try {
    await store.transactWrite(ops);
    created = true;
  } catch (error) {
    if (!isTransactionCancelled(error)) {
      logError("engine_step_failed", { step: "open_create" });
      throw error;
    }
  }

  let target = incidentId;
  if (created) {
    logInfo("incident_opened", { incidentId, eventId: event.eventId });
    if (droppedBytes !== undefined) logWarn("incident_details_dropped", { incidentId, bytes: droppedBytes });
  } else {
    const existing = await step("open_find_existing", undefined, () =>
      findExistingIncident(store, event.eventId, event.dedupKey, occurredAtMs),
    );
    if (existing.kind === "late") {
      logInfo("incident_late_open_ignored", { eventId: event.eventId });
      return "late_ignored";
    }
    if (existing.kind === "none") {
      // Another cancellation reason (store conflict): let accept fail so the adapter retries (3.2).
      logError("engine_step_failed", { step: "open_create" });
      throw new Error("open transaction cancelled");
    }
    if (!existing.open || existing.started) {
      // A closed incident is never restarted; a started one needs nothing (2.1, 2.2).
      logInfo("incident_duplicate_dropped", { incidentId: existing.incidentId, eventId: event.eventId });
      return "duplicate";
    }
    target = existing.incidentId;
  }

  const input: WorkflowInput = {
    incidentId: target,
    tier1WaitSeconds: waits.waits.tier1Seconds,
    tier2WaitSeconds: waits.waits.tier2Seconds,
  };
  await step("open_start", target, () => startExecution(deps, input));
  await step("open_mark_started", target, async () => {
    try {
      await store.transactWrite([
        {
          kind: "update",
          key: incidentKey(target),
          set: { started: true },
          when: [{ kind: "attrEquals", attr: "status", value: "open" }],
        },
      ]);
    } catch (error) {
      // Closed in between: the mark is only an optimisation (design "Open path").
      if (!isTransactionCancelled(error)) throw error;
    }
  });
  logInfo("incident_execution_started", { incidentId: target, eventId: event.eventId });
  return created ? "created" : "recovered";
}

async function startExecution(deps: OpenDeps, input: WorkflowInput): Promise<void> {
  try {
    await deps.starter.startExecution({
      stateMachineArn: deps.stateMachineArn,
      name: input.incidentId,
      input: JSON.stringify(input),
    });
  } catch (error) {
    // An existing execution is success (3.5).
    if (error instanceof Error && error.name === "ExecutionAlreadyExists") return;
    throw error;
  }
}

type Existing =
  | { kind: "found"; incidentId: string; open: boolean; started: boolean }
  | { kind: "late" }
  | { kind: "none" };

/** After a cancelled create: find the incident that blocked it, by `eventId` first and then by the open key. */
async function findExistingIncident(
  store: TableStore,
  eventId: string,
  dedupKey: string,
  occurredAtMs: number,
): Promise<Existing> {
  const guard = (await store.getItem(eventGuardKey(eventId))) as EventGuardItem | undefined;
  let incidentId: string | undefined = guard?.incidentId;
  if (incidentId === undefined) {
    const lock = (await store.getItem(dedupLockKey(dedupKey))) as DedupLockItem | undefined;
    if (lock?.lastResolveMs !== undefined && occurredAtMs < lock.lastResolveMs) return { kind: "late" };
    incidentId = lock?.openIncidentId;
  }
  if (incidentId === undefined) return { kind: "none" };
  const incident = await store.getItem(incidentKey(incidentId));
  if (incident === undefined) return { kind: "none" };
  return {
    kind: "found",
    incidentId,
    open: incident["status"] === "open",
    started: incident["started"] === true,
  };
}
