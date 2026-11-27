// Fake AWS reads for web-context (control-room-ui 6.1 to 6.7, 7.1 to 7.4): alarm tags, log groups,
// Logs Insights queries and CloudTrail lookups. Each operation can fail on its own, so a test can break
// one section and check the other still answers (6.7, 7.4). Insights answers "Running" for a set number
// of polls, or forever, so the 8 s poll cap can be driven on a fake clock.
import type { FakeClock } from "./fake-clock";

export type ContextOperation =
  | "listTags"
  | "describeLogGroups"
  | "startQuery"
  | "getQueryResults"
  | "stopQuery"
  | "lookupEvents";

export interface ContextCall {
  readonly operation: ContextOperation;
  readonly input: unknown;
  /** Fake time at which the call started, 0 without a clock. */
  readonly at: number;
}

export interface InsightsQueryInput {
  readonly logGroupNames: readonly string[];
  readonly queryString: string;
  /** Epoch seconds, as the Logs API takes them. */
  readonly startTime: number;
  readonly endTime: number;
  readonly limit?: number;
}

export type InsightsStatus = "Scheduled" | "Running" | "Complete" | "Failed" | "Cancelled";

export interface InsightsResults {
  readonly status: InsightsStatus;
  /** One row per line, each a list of field/value pairs. */
  readonly results: { field: string; value: string }[][];
}

export interface CloudTrailLookupInput {
  readonly StartTime: Date;
  readonly EndTime: Date;
  readonly LookupAttributes?: readonly { AttributeKey: string; AttributeValue: string }[];
  readonly MaxResults?: number;
  readonly NextToken?: string;
}

/** A CloudTrail event as the SDK returns it, with its raw JSON in `CloudTrailEvent`. */
export interface FakeTrailEvent {
  readonly EventId: string;
  readonly EventName: string;
  readonly EventSource: string;
  readonly EventTime: Date;
  readonly Username?: string;
  readonly Resources?: readonly { ResourceType?: string; ResourceName?: string }[];
  /** Raw event JSON. Tests put sensitive fields here to prove redaction drops them. */
  readonly CloudTrailEvent?: string;
  /** Any extra field AWS might add later. */
  readonly [extra: string]: unknown;
}

export interface FakeContextAwsOptions {
  /** Tags per alarm ARN. */
  readonly tags?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly logGroups?: readonly string[];
  /** Rows returned when the query completes. */
  readonly insightsRows?: InsightsResults["results"];
  /** Polls that answer "Running" before "Complete". Use `Infinity` for a query that never finishes. Default 0. */
  readonly pollsUntilComplete?: number;
  readonly trailEvents?: readonly FakeTrailEvent[];
  readonly clock?: FakeClock;
}

export interface FakeContextAws {
  listTags(resourceArn: string): Promise<Record<string, string>>;
  /** Names starting with `prefix`, at most `limit` (default: all). */
  describeLogGroups(prefix: string, limit?: number): Promise<string[]>;
  startQuery(input: InsightsQueryInput): Promise<{ queryId: string }>;
  getQueryResults(queryId: string): Promise<InsightsResults>;
  stopQuery(queryId: string): Promise<void>;
  lookupEvents(input: CloudTrailLookupInput): Promise<{ Events: FakeTrailEvent[]; NextToken?: string }>;

  setTags(resourceArn: string, tags: Record<string, string>): void;
  setLogGroups(names: readonly string[]): void;
  setInsightsRows(rows: InsightsResults["results"]): void;
  setPollsUntilComplete(polls: number): void;
  setTrailEvents(events: readonly FakeTrailEvent[]): void;

  /** The next calls of this operation reject with these errors, one per call, then answer normally. */
  failNext(operation: ContextOperation, ...errors: Error[]): void;
  /** Every call of this operation rejects with this error until `clearFaults`. */
  failAll(operation: ContextOperation, error: Error): void;
  /** The query itself ends as "Failed" instead of "Complete" (no exception). */
  failQuery(): void;
  clearFaults(): void;

  /** Every call in order, including failed ones. */
  readonly calls: readonly ContextCall[];
  callsOf(operation: ContextOperation): ContextCall[];
  /** Ids of queries stopped through `stopQuery`. */
  readonly stoppedQueries: readonly string[];
}

/** Error with an SDK-style `name`, for fault injection (for example `ThrottlingException`). */
export function awsError(name: string, message = name): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

export function createFakeContextAws(options: FakeContextAwsOptions = {}): FakeContextAws {
  const { clock } = options;
  const tags = new Map(Object.entries(options.tags ?? {}));
  let logGroups = [...(options.logGroups ?? [])];
  let rows = options.insightsRows ?? [];
  let pollsUntilComplete = options.pollsUntilComplete ?? 0;
  let trail = [...(options.trailEvents ?? [])];
  let queryFails = false;

  const calls: ContextCall[] = [];
  const queued = new Map<ContextOperation, Error[]>();
  const fixed = new Map<ContextOperation, Error>();
  const queries = new Map<string, { polls: number; stopped: boolean; fails: boolean }>();
  const stoppedQueries: string[] = [];

  const enter = (operation: ContextOperation, input: unknown): void => {
    calls.push({ operation, input, at: clock?.now() ?? 0 });
    const fault = queued.get(operation)?.shift() ?? fixed.get(operation);
    if (fault !== undefined) throw fault;
  };

  return {
    async listTags(resourceArn) {
      enter("listTags", resourceArn);
      return { ...(tags.get(resourceArn) ?? {}) };
    },
    async describeLogGroups(prefix, limit) {
      enter("describeLogGroups", { prefix, limit });
      const matching = logGroups.filter((name) => name.startsWith(prefix));
      return limit === undefined ? matching : matching.slice(0, limit);
    },
    async startQuery(input) {
      enter("startQuery", input);
      const queryId = `query-${queries.size + 1}`;
      queries.set(queryId, { polls: 0, stopped: false, fails: queryFails });
      return { queryId };
    },
    async getQueryResults(queryId) {
      enter("getQueryResults", queryId);
      const query = queries.get(queryId);
      if (query === undefined) throw awsError("ResourceNotFoundException");
      if (query.stopped) return { status: "Cancelled", results: [] };
      query.polls += 1;
      if (query.fails) return { status: "Failed", results: [] };
      if (query.polls <= pollsUntilComplete) {
        // Like the real service, a running query may already hold partial rows.
        return { status: "Running", results: structuredClone(rows.slice(0, Math.floor(rows.length / 2))) };
      }
      return { status: "Complete", results: structuredClone(rows) };
    },
    async stopQuery(queryId) {
      enter("stopQuery", queryId);
      const query = queries.get(queryId);
      if (query !== undefined) query.stopped = true;
      stoppedQueries.push(queryId);
    },
    async lookupEvents(input) {
      enter("lookupEvents", input);
      const from = input.StartTime.getTime();
      const to = input.EndTime.getTime();
      const inWindow = trail
        .filter((e) => e.EventTime.getTime() >= from && e.EventTime.getTime() <= to)
        .sort((a, b) => b.EventTime.getTime() - a.EventTime.getTime());
      const max = input.MaxResults ?? 50;
      const page = inWindow.slice(0, max);
      return inWindow.length > max
        ? { Events: structuredClone(page), NextToken: "more" }
        : { Events: structuredClone(page) };
    },

    setTags: (resourceArn, t) => void tags.set(resourceArn, { ...t }),
    setLogGroups: (names) => void (logGroups = [...names]),
    setInsightsRows: (r) => void (rows = structuredClone(r)),
    setPollsUntilComplete: (polls) => void (pollsUntilComplete = polls),
    setTrailEvents: (events) => void (trail = [...events]),

    failNext(operation, ...errors) {
      queued.set(operation, [...(queued.get(operation) ?? []), ...errors]);
    },
    failAll: (operation, error) => void fixed.set(operation, error),
    failQuery: () => void (queryFails = true),
    clearFaults() {
      queued.clear();
      fixed.clear();
      queryFails = false;
    },

    calls,
    callsOf: (operation) => calls.filter((c) => c.operation === operation),
    stoppedQueries,
  };
}
