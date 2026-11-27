// Table access: key helpers and item set, see design.md "Data Models".
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import type { IncidentSource } from "../../contracts/incident-event/v0/types";

export interface ItemKey {
  readonly pk: string;
  readonly sk: string;
}

export type Tier = 1 | 2;

/** `EVT#` items expire 30 days after they are written. No other item carries `expiresAt`. */
export const EVENT_GUARD_TTL_SECONDS = 30 * 24 * 60 * 60;

export const ROSTER_PARTITION = "ROSTER";
export const INCIDENT_SORT_KEY = "INCIDENT";
export const TIMELINE_PREFIX = "E#";
export const MARKER_PREFIX = "S#";

const SEQUENCE_WIDTH = 10;

export function incidentKey(incidentId: string): ItemKey {
  return { pk: incidentId, sk: INCIDENT_SORT_KEY };
}

/** Zero-padded so a sort-key prefix query on `E#` returns the timeline in order. */
export function timelineEventKey(incidentId: string, seq: number): ItemKey {
  if (!Number.isSafeInteger(seq) || seq < 1) {
    throw new RangeError("seq must be a positive integer");
  }
  return { pk: incidentId, sk: `${TIMELINE_PREFIX}${String(seq).padStart(SEQUENCE_WIDTH, "0")}` };
}

export function stepMarkerKey(incidentId: string, stepKey: string): ItemKey {
  return { pk: incidentId, sk: `${MARKER_PREFIX}${stepKey}` };
}

export function dedupLockKey(dedupKey: string): ItemKey {
  return { pk: `KEY#${dedupKey}`, sk: "STATE" };
}

export function eventGuardKey(eventId: string): ItemKey {
  return { pk: `EVT#${eventId}`, sk: "SEEN" };
}

export function rosterEntryKey(tier: Tier): ItemKey {
  return { pk: ROSTER_PARTITION, sk: `TIER#${tier}` };
}

/** The constant `listPk` of every incident item: one list partition for the `by-time` index. */
export const LIST_PARTITION = "INCIDENT";

const LIST_TIME_WIDTH = 16;

/** The only builder of `listSk`: zero-padded epoch ms, `#`, incident id. Text order equals (epoch ms, id) order. */
export function buildListSk(occurredAtMs: number, incidentId: string): string {
  if (!Number.isSafeInteger(occurredAtMs) || occurredAtMs < 0) {
    throw new RangeError("occurredAtMs must be a non-negative integer");
  }
  const padded = String(occurredAtMs).padStart(LIST_TIME_WIDTH, "0");
  if (padded.length > LIST_TIME_WIDTH) throw new RangeError("occurredAtMs is too large");
  return `${padded}#${incidentId}`;
}

export type IncidentStatus = "open" | "closed";
export type TierStage = "tier1" | "tier2" | "exhausted";
export type AckChannel = "web" | "phone";

export interface IncidentItem extends ItemKey {
  readonly status: IncidentStatus;
  readonly level: number;
  readonly tierStage: TierStage;
  readonly seqCounter: number;
  readonly started: boolean;
  readonly waitToken?: string;
  readonly ack?: {
    readonly tier: Tier;
    readonly name: string;
    readonly role: string;
    readonly channel: AckChannel;
  };
  readonly eventId: string;
  readonly dedupKey: string;
  readonly occurredAt: string;
  readonly summary: string;
  /** `{ kind, ref }` of the opening event; read by the web context, not by the engine. */
  readonly source: IncidentSource;
  /** `details` of the opening event, stored only within the details budget; never read by the engine. */
  readonly details?: Record<string, unknown>;
  /** Keys of the `by-time` index. */
  readonly listPk: string;
  readonly listSk: string;
}

export interface StepMarkerItem extends ItemKey {
  readonly seq: number;
}

export interface DedupLockItem extends ItemKey {
  readonly openIncidentId?: string;
  /** Epoch milliseconds of the open incident's `occurredAt`. */
  readonly openOccurredAtMs?: number;
  readonly latestIncidentId?: string;
  /** Epoch milliseconds, monotonic maximum over processed resolves. */
  readonly lastResolveMs?: number;
}

export interface EventGuardItem extends ItemKey {
  readonly incidentId: string;
  /** Epoch seconds, the table TTL attribute. */
  readonly expiresAt: number;
}

export interface RosterEntryItem extends ItemKey {
  readonly name: string;
  readonly role: string;
  readonly tier: Tier;
  /** Name of the parameter that holds the phone number; never the number. */
  readonly phoneParameterName: string;
}

/** The only builder of an item with `expiresAt`. `now` is injectable for tests. */
export function buildEventGuardItem(
  eventId: string,
  incidentId: string,
  now: Date = new Date(),
): EventGuardItem {
  return {
    ...eventGuardKey(eventId),
    incidentId,
    expiresAt: Math.floor(now.getTime() / 1000) + EVENT_GUARD_TTL_SECONDS,
  };
}

export function createDocumentClient(): DynamoDBDocumentClient {
  return DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
}
