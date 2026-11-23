// Light publisher, see design.md "Current_State read", "Read-after-publish loop" and "Failure handling".
import Ajv2020Module from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import schema from "../../contracts/device-signal/v0/schema.json";
import type { DeviceSignalV0 } from "../../contracts/device-signal/v0/types";
import { logError, logInfo, logWarn } from "../shared/log";
import type { Env } from "./config.js";
import { readIotDataEndpoint, readSignalTopic } from "./config.js";
import { createIotPort, type IotPort } from "./iot-port.js";
import type { LightLevel } from "./light-effect.js";
import { createLightReader, type LightReader } from "./light-reader.js";

// ajv and ajv-formats are CommonJS; same loading as services/shared/validator.ts.
const Ajv2020 = (Ajv2020Module as any).default ?? Ajv2020Module;
const addFormats = (addFormatsModule as any).default ?? addFormatsModule;
const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateSignal = ajv.compile(schema);

/** One deadline for the whole call (2.9). */
export const CALL_DEADLINE_MS = 2000;
/** At most this many publishes per call, retries included (1.8, 2.10). */
export const MAX_PUBLISHES = 3;

/** The state of one Incident as the table records it (1.1). */
export interface CurrentState {
  readonly incidentId: string;
  readonly level: LightLevel;
  /** The item's `seqCounter` at the time of the read. */
  readonly seq: number;
}

export type SkipReason = "incident_not_found" | "no_light_level";
export type LoggedSkipReason = SkipReason | "invalid_message" | "bound_reached" | "deadline";

export type CurrentStateResult =
  | { readonly kind: "state"; readonly state: CurrentState }
  /** Nothing to publish (1.6, 1.7). The caller logs one `light_publish_skipped` line with this reason. */
  | { readonly kind: "skip"; readonly reason: SkipReason };

function isLightLevel(value: unknown): value is LightLevel {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

/**
 * Reads the Current_State with one consistent `GetItem` through the reader (1.1). The requested level of the
 * caller is never an input (1.2). Closed gives 0, open gives `lightLevel`. A missing item, or an open item
 * with no valid `lightLevel`, gives a skip result. A failed or aborted read, or an item without a numeric
 * `seqCounter`, throws; the caller logs it as `light_read_failed` (2.2).
 */
export async function readCurrentState(
  reader: LightReader,
  incidentId: string,
  timeLeftMs: number,
): Promise<CurrentStateResult> {
  const item = await reader.getIncident(incidentId, timeLeftMs);
  if (item === undefined) return { kind: "skip", reason: "incident_not_found" };

  const seq = item["seqCounter"];
  if (typeof seq !== "number" || !Number.isSafeInteger(seq)) {
    throw new Error("incident item has no sequence counter");
  }
  if (item["status"] === "closed") return { kind: "state", state: { incidentId, level: 0, seq } };

  const level = item["lightLevel"];
  if (!isLightLevel(level)) return { kind: "skip", reason: "no_light_level" };
  return { kind: "state", state: { incidentId, level, seq } };
}

export interface PublishLightStateDeps {
  readonly env?: Env;
  readonly reader?: LightReader;
  readonly port?: IotPort;
  /** Epoch milliseconds. Injected in tests; drives the deadline and the message `at`. */
  readonly now?: () => number;
}

function safeLog(write: () => void): void {
  try {
    write();
  } catch {
    // A log call must never make the publisher throw.
  }
}

/**
 * Publishes the Current_State of the Incident and re-reads it until it matches what was published, at most
 * 3 publishes and 2 s per call. Never throws and never writes to the table. Every failure or skip writes one
 * log line; no payload, endpoint or topic is logged.
 */
export async function publishCurrentState(
  incidentId: string,
  deps: PublishLightStateDeps = {},
): Promise<void> {
  const env = deps.env ?? process.env;
  const now = deps.now ?? Date.now;
  const started = now();
  const timeLeft = (): number => CALL_DEADLINE_MS - (now() - started);
  const skip = (reason: LoggedSkipReason): void =>
    safeLog(() => logWarn("light_publish_skipped", { incidentId, reason }));
  const readFailed = (): void => safeLog(() => logError("light_read_failed", { incidentId }));

  try {
    // Configuration is read at call time, so a core without devices never needs it (2.7, 2.8).
    let endpoint: string;
    let topic: string;
    try {
      endpoint = readIotDataEndpoint(env);
    } catch {
      safeLog(() => logError("light_config_missing", { incidentId, variable: "IOT_DATA_ENDPOINT" }));
      return;
    }
    try {
      topic = readSignalTopic(env);
    } catch {
      safeLog(() => logError("light_config_missing", { incidentId, variable: "SIGNAL_TOPIC" }));
      return;
    }
    const reader = deps.reader ?? createLightReader({ env });
    const port = deps.port ?? createIotPort({ endpoint });

    const read = async (): Promise<CurrentStateResult | undefined> => {
      if (timeLeft() <= 0) {
        skip("deadline");
        return undefined;
      }
      try {
        return await readCurrentState(reader, incidentId, timeLeft());
      } catch {
        readFailed();
        return undefined;
      }
    };

    let result = await read();
    let publishes = 0;
    for (;;) {
      if (result === undefined) return;
      if (result.kind === "skip") {
        skip(result.reason);
        return;
      }
      const state = result.state;

      const message: DeviceSignalV0 = {
        schemaVersion: "0",
        level: state.level,
        incidentId: state.incidentId,
        seq: state.seq,
        at: new Date(now()).toISOString(),
      };
      if (!validateSignal(message)) {
        skip("invalid_message");
        return;
      }
      const payload = JSON.stringify(message);

      // One publish, plus one retry of a failed publish while time is left (2.10).
      let published = false;
      for (let attempt = 0; attempt < 2 && !published; attempt++) {
        if (attempt === 0 && timeLeft() <= 0) {
          skip("deadline");
          return;
        }
        if (attempt === 1 && (timeLeft() <= 0 || publishes >= MAX_PUBLISHES)) break;
        publishes++;
        try {
          await port.publish({ topic, payload }, timeLeft());
          published = true;
        } catch {
          // Retry decision is made at the top of the next attempt.
        }
      }
      if (!published) {
        safeLog(() => logError("light_publish_failed", { incidentId, lightLevel: state.level }));
        return;
      }
      safeLog(() => logInfo("light_published", { incidentId, lightLevel: state.level, seq: state.seq }));

      // Re-read and compare; state only moves forward, so a match means nothing stale is left (1.8, 1.9).
      const next = await read();
      if (next === undefined) return;
      if (next.kind === "state" && next.state.level === state.level && next.state.seq === state.seq) return;
      if (publishes >= MAX_PUBLISHES) {
        skip("bound_reached");
        return;
      }
      result = next;
    }
  } catch {
    // Backstop: the publisher never throws.
    safeLog(() => logError("light_publish_failed", { incidentId }));
  }
}
