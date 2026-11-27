/**
 * Logs reader of the Context_API (design "Context", Logs reader; 6.2, 6.3, 6.4).
 * Reads the alarm tag, finds log groups by its prefix and runs one constant Logs Insights query
 * over the Window. Clients come from the factory in `clients.ts`; this module creates none.
 */
import { ListTagsForResourceCommand } from "@aws-sdk/client-cloudwatch";
import {
  DescribeLogGroupsCommand,
  GetQueryResultsCommand,
  StartQueryCommand,
  StopQueryCommand,
} from "@aws-sdk/client-cloudwatch-logs";
import type { ContextClients } from "./clients";
import { logGroupPrefixFromTags, type Window } from "./scope";

/** Maximum log groups searched (6.2). */
export const MAX_LOG_GROUPS = 50;
/** Maximum lines returned (6.2). */
export const MAX_LOG_LINES = 50;
/** Fixed pause between polls of the running query. */
export const POLL_INTERVAL_MS = 500;
/** The query is stopped and answered as partial after this long (6.4). */
export const POLL_CAP_MS = 8_000;

const MAX_LINE_LENGTH = 1_000;

/**
 * The one query. A constant: no request input reaches it (6.3). The window, groups and limit
 * are API parameters, not query text.
 */
export const LOGS_QUERY =
  "fields @timestamp, @message, @log | filter @message like /(?i)(error|exception|fatal|timeout)/ | sort @timestamp desc | limit 50";

export interface LogLine {
  readonly time: string;
  readonly message: string;
  /** Log group name. */
  readonly group: string;
}

export type LogsSection =
  | { readonly status: "ok" | "partial"; readonly lines: readonly LogLine[] }
  | { readonly status: "error"; readonly lines: readonly [] };

/** `null`: no logs section and no error (6.5). */
export type LogsResult = LogsSection | null;

export interface ReaderClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const systemClock: ReaderClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface ReadLogsInput {
  readonly clients: ContextClients;
  readonly alarmArn: string;
  readonly window: Window;
  readonly clock?: ReaderClock;
}

type Row = ReadonlyArray<{ readonly field?: string | undefined; readonly value?: string | undefined }>;

function toLine(row: Row): LogLine {
  const get = (name: string): string => row.find((c) => c.field === name)?.value ?? "";
  const log = get("@log");
  // `@log` is "<account>:<group>".
  const group = log.includes(":") ? log.slice(log.indexOf(":") + 1) : log;
  return { time: get("@timestamp"), message: get("@message").slice(0, MAX_LINE_LENGTH), group };
}

function toLines(rows: readonly Row[] | undefined): LogLine[] {
  return (rows ?? []).slice(0, MAX_LOG_LINES).map(toLine);
}

export async function readLogs(input: ReadLogsInput): Promise<LogsResult> {
  const { clients, alarmArn, window } = input;
  const clock = input.clock ?? systemClock;
  try {
    const tags = await clients.cloudwatch.send(new ListTagsForResourceCommand({ ResourceARN: alarmArn }));
    const prefix = logGroupPrefixFromTags(tags.Tags);
    if (prefix === null) return null;

    const groupsReply = await clients.logs.send(
      new DescribeLogGroupsCommand({ logGroupNamePrefix: prefix, limit: MAX_LOG_GROUPS }),
    );
    const groups = (groupsReply.logGroups ?? [])
      .map((g) => g.logGroupName)
      .filter((n): n is string => typeof n === "string" && n !== "")
      .slice(0, MAX_LOG_GROUPS);
    if (groups.length === 0) return null;

    const started = await clients.logs.send(
      new StartQueryCommand({
        logGroupNames: groups,
        queryString: LOGS_QUERY,
        startTime: Math.floor(window.startMs / 1000),
        endTime: Math.ceil(window.endMs / 1000),
        limit: MAX_LOG_LINES,
      }),
    );
    const queryId = started.queryId;
    if (!queryId) return { status: "error", lines: [] };

    const begin = clock.now();
    for (;;) {
      const reply = await clients.logs.send(new GetQueryResultsCommand({ queryId }));
      if (reply.status === "Complete") return { status: "ok", lines: toLines(reply.results) };
      if (reply.status === "Failed" || reply.status === "Cancelled" || reply.status === "Timeout") {
        return { status: "error", lines: [] };
      }
      const remaining = POLL_CAP_MS - (clock.now() - begin);
      if (remaining <= 0) {
        const lines = toLines(reply.results);
        await clients.logs.send(new StopQueryCommand({ queryId })).catch(() => undefined);
        return { status: "partial", lines };
      }
      await clock.sleep(Math.min(POLL_INTERVAL_MS, remaining));
    }
  } catch {
    return { status: "error", lines: [] };
  }
}
