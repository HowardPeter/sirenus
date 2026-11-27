/**
 * The one client factory for context (design "Context", 8.6). No other module creates a
 * CloudWatch, Logs or CloudTrail client. It returns the Lambda's own clients for its own account
 * only, or refuses with "other account". A later multi-account build swaps this one function.
 */
import { CloudTrailClient } from "@aws-sdk/client-cloudtrail";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import { CloudWatchLogsClient } from "@aws-sdk/client-cloudwatch-logs";
import { isOtherScope, type OwnScope } from "./scope";

export interface ContextClients {
  readonly cloudwatch: CloudWatchClient;
  readonly logs: CloudWatchLogsClient;
  readonly cloudtrail: CloudTrailClient;
}

export type ClientsResult =
  | { readonly ok: true; readonly clients: ContextClients }
  | { readonly ok: false; readonly reason: "other_account" };

const cache = new Map<string, ContextClients>();

/**
 * `ref` is `source.ref` of the incident (may be absent or not an ARN). An ARN of another account
 * or region is refused (6.6); anything else gets the own clients.
 */
export function getContextClients(ref: string | undefined, own: OwnScope): ClientsResult {
  if (ref !== undefined && isOtherScope(ref, own)) return { ok: false, reason: "other_account" };
  const key = `${own.account}:${own.region}`;
  let clients = cache.get(key);
  if (!clients) {
    clients = {
      cloudwatch: new CloudWatchClient({ region: own.region }),
      logs: new CloudWatchLogsClient({ region: own.region }),
      cloudtrail: new CloudTrailClient({ region: own.region }),
    };
    cache.set(key, clients);
  }
  return { ok: true, clients };
}
