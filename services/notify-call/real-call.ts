// Real fork of the call step. Spec: voice-operator design "Call_Step", "Exactly one call per tier" (2.1 to 2.9, 3.1 to 3.7).
// Runs after the shared prefix (call_requested written, token stored). A failed start is a log line only:
// no timeline event, no failure signal, so the Tier_Wait timeout decides.
import { StartOutboundVoiceContactCommand, type ConnectClient } from "@aws-sdk/client-connect";
import { logError, logInfo } from "../shared/log";
import type { Budget } from "../shared/call-budget";
import { buildScript, type ScriptLevel } from "../shared/operator-script";
import type { RosterEntry } from "../engine/roster";
import type { TableStore } from "../engine/store";
import { incidentKey, timelineEventKey, type Tier } from "../engine/table";
import { errorCodeOf, readCallConfig, type CallConfig, type SsmReader } from "./config";

/** Request fields sent to Connect. Attribute names are in docs/briefs/m4-voice-operator-infra.md. */
export interface StartContactInput {
  readonly ClientToken: string;
  readonly InstanceId: string;
  readonly ContactFlowId: string;
  readonly DestinationPhoneNumber: string;
  readonly SourcePhoneNumber: string;
  readonly Attributes: Readonly<Record<string, string>>;
}

/** The one Connect call this step makes. */
export interface ConnectStarter {
  startOutboundVoiceContact(
    input: StartContactInput,
    attemptTimeoutMs?: number,
  ): Promise<{ readonly ContactId?: string }>;
}

export function createConnectStarter(client: ConnectClient): ConnectStarter {
  return {
    async startOutboundVoiceContact(input, attemptTimeoutMs) {
      const out = await client.send(
        new StartOutboundVoiceContactCommand({ ...input, Attributes: { ...input.Attributes } }),
        attemptTimeoutMs === undefined ? undefined : { abortSignal: AbortSignal.timeout(attemptTimeoutMs) },
      );
      return { ContactId: out.ContactId };
    },
  };
}

/** Clients of the real fork. */
export interface RealCallDeps {
  readonly ssm: SsmReader;
  readonly connect: ConnectStarter;
}

export type RealCallOutcome =
  | { readonly kind: "closed" }
  | { readonly kind: "skipped"; readonly reason: "acked" | "stage_moved" }
  | { readonly kind: "placed" }
  | { readonly kind: "failed"; readonly errorCode: string };

export interface RealCallInput {
  readonly store: TableStore;
  readonly incidentId: string;
  readonly tier: Tier;
  /** Sequence number of this tier's `call_requested` event. */
  readonly seq: number;
  readonly entry: RosterEntry;
  readonly prefix: string | undefined;
  /** Budget started at the start of the step. */
  readonly budget: Budget;
}

const CONNECT_IDEMPOTENCY = "IdempotencyException";

/** Stable per incident and tier. Incident ids hold only letters, digits, `-` and `_`; no phone data. */
export function clientToken(incidentId: string, tier: Tier): string {
  return `sirenus-${incidentId}-tier${tier}`;
}

function failStart(incidentId: string, tier: Tier, errorCode: string): RealCallOutcome {
  logError("call_start_failed", { incidentId, tier, errorCode });
  return { kind: "failed", errorCode };
}

function levelOf(value: unknown): ScriptLevel {
  return value === 0 || value === 1 || value === 2 || value === 3 ? value : 2;
}

/** Seconds from the incident's `occurredAt` to the `at` of the `call_requested` event; never negative. */
async function elapsedSeconds(input: RealCallInput, occurredAt: unknown): Promise<number | undefined> {
  const event = await input.store.getItem(timelineEventKey(input.incidentId, input.seq));
  const at = typeof event?.["at"] === "string" ? Date.parse(event["at"]) : NaN;
  const from = typeof occurredAt === "string" ? Date.parse(occurredAt) : NaN;
  if (Number.isNaN(at) || Number.isNaN(from)) return undefined;
  return Math.max(0, (at - from) / 1000);
}

/** Re-reads the incident, reads configuration, builds the Script and asks Connect. Table errors propagate; SSM and Connect errors never throw. */
export async function runRealCall(deps: RealCallDeps, input: RealCallInput): Promise<RealCallOutcome> {
  const { store, incidentId, tier, entry, budget } = input;

  const incident = await store.getItem(incidentKey(incidentId));
  if (incident === undefined || incident["status"] !== "open") return { kind: "closed" };
  if (incident["ack"] !== undefined) {
    logInfo("call_skipped", { incidentId, tier, reason: "acked" });
    return { kind: "skipped", reason: "acked" };
  }
  if (incident["tierStage"] !== `tier${tier}`) {
    logInfo("call_skipped", { incidentId, tier, reason: "stage_moved" });
    return { kind: "skipped", reason: "stage_moved" };
  }

  const elapsed = await elapsedSeconds(input, incident["occurredAt"]);
  const summary = incident["summary"];
  if (elapsed === undefined || typeof summary !== "string") return failStart(incidentId, tier, "UnknownError");

  const read = await readCallConfig(
    { ssm: deps.ssm, budget },
    { prefix: input.prefix, phoneParameterName: entry.phoneParameterName },
  );
  if (!read.ok) return failStart(incidentId, tier, read.errorCode);
  const config: CallConfig = read.config;

  const script = buildScript({
    level: levelOf(incident["level"]),
    summary,
    elapsedSeconds: elapsed,
    tier,
    onCallName: entry.name,
  });
  const request: StartContactInput = {
    ClientToken: clientToken(incidentId, tier),
    InstanceId: config.instanceId,
    ContactFlowId: config.flowId,
    DestinationPhoneNumber: config.destinationNumber,
    SourcePhoneNumber: config.sourceNumber,
    Attributes: {
      incidentId,
      tier: String(tier),
      script,
      voiceId: config.voice.voiceId,
      voiceEngine: config.voice.engine,
    },
  };

  try {
    const out = await budget.run((ms) => deps.connect.startOutboundVoiceContact(request, ms));
    logInfo("call_placed", { incidentId, tier, contactId: out.ContactId });
    return { kind: "placed" };
  } catch (err) {
    const code = errorCodeOf(err);
    if (code === CONNECT_IDEMPOTENCY) {
      // The same token already placed this call: not a failure, and no second ring.
      logInfo("call_placed", { incidentId, tier });
      return { kind: "placed" };
    }
    return failStart(incidentId, tier, code);
  }
}
